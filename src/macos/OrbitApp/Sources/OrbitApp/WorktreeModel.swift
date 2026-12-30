import Foundation
import Observation
import OrbitKit

/// Drives the worktree status bar for one session: the `SessionDetail` snapshot behind the bar, the
/// lazily-fetched per-file diffs, and the commit / merge / resolve-in-session actions with their
/// shared busy flag. Split out of `ConsoleModel` so the console keeps to stream + composer +
/// approvals; owned by it (`console.worktree`) and rendered by `WorktreeBar`. `isSessionLive` and
/// `onOutcome` are wired by `ConsoleModel` — the session's live status (poll cadence) and the toast
/// host are the only context it needs from its host. `onAccepted` and `onDetail` are wired by
/// `ConsoleRegistry`, which follows a merge/commit to its result after this console loses focus.
@MainActor
@Observable
final class WorktreeModel {
    private let sessionID: String
    private let api: APIClient

    /// Whether the host session is currently live — drives the poll cadence. Wired by `ConsoleModel`.
    @ObservationIgnored var isSessionLive: () -> Bool = { false }
    /// Surface a user-facing status line ("Commit failed"…) on the host console. Wired by `ConsoleModel`.
    /// Every outcome of a worktree action — success and failure alike — goes to the app's toast
    /// host, which is where web puts them too (`sessionNotice`): a merge result is a session result,
    /// not a comment on what you just typed, so it doesn't belong in the composer's error line.
    /// Failures carry a warning/error tone, which is what keeps them on screen until dismissed.
    @ObservationIgnored var onOutcome: (ToastRequest) -> Void = { _ in }
    /// A Merge or Commit the server accepted. The runner answers on a later heartbeat, when the user
    /// may be anywhere and this model's poll has stopped with the console's focus — so the result
    /// card comes from whoever follows the request from here, not from this model.
    @ObservationIgnored var onAccepted: (PendingSessionOperations.Kind) -> Void = { _ in }
    /// Every detail read after the latest accepted request. The bar's poll usually sees the runner's
    /// answer first, and the result card should land with the bar's own change.
    @ObservationIgnored var onDetail: (SessionDetail) -> Void = { _ in }
    /// Requests accepted so far. A read already in flight when one is accepted can carry the status
    /// from before it — none at all on a first merge, which reads as superseded — so it isn't passed on.
    @ObservationIgnored private var acceptedCount = 0
    /// Surface a transient, informational status line that auto-dismisses (the resume confirmation).

    /// GET /sessions/:id detail driving the status bar (branch, changedFiles +/− stats, merge /
    /// commit status, targets). Polled while the console is on screen — see `startPolling`.
    private(set) var detail: SessionDetail?
    /// Per-file unified diffs for the expandable diff sheet, fetched lazily when it opens.
    private(set) var diff: [FilePatch] = []
    /// Diff loading has its own state: waiting for a live refresh must not disable Commit/Merge or
    /// race their shared action flag back to false.
    private(set) var diffLoading = false
    private(set) var diffRefreshing = false
    private(set) var busy = false
    @ObservationIgnored private var diffLoadGeneration = 0

    /// Web uses the same two-second cadence and gives the runner eight chances to publish the
    /// freshly recomputed snapshot (about 16 seconds total).
    private static let diffRefreshPolls = 8
    private static let diffRefreshInterval: TimeInterval = 2

    init(sessionID: String, api: APIClient) {
        self.sessionID = sessionID
        self.api = api
    }

    /// The account's UI language, for the cards this model hands the toast host.
    private var l10n: OrbitL10n { OrbitL10n(UiLanguageCache.resolved(for: api.baseURL)) }

    /// Fetch the session detail behind the status bar (branch / changedFiles / merge+commit status).
    /// Best-effort: a failure keeps the last snapshot so a transient blip doesn't blank the bar.
    func loadDetail() async {
        guard !sessionID.isEmpty else { return }
        let acceptedBefore = acceptedCount
        do {
            let next = try await api.sessionDetail(sessionID)
            surfaceRetry(from: detail, to: next)
            detail = next
            if acceptedBefore == acceptedCount { onDetail(next) }
        }
        catch { /* keep last */ }
    }

    /// Best-effort refresh when opening the inline commits list on a live session: the agent may
    /// have committed since the last turn ended (web parity: `SessionOutputs` `toggleCommits`).
    func refreshBranchForCommitList() async {
        guard !sessionID.isEmpty, canRefreshLiveDiff else { return }
        try? await api.refreshDiff(sessionID: sessionID)
        await loadDetail()
    }

    /// Keep the status bar current while the console is focused, mirroring web's refetch policy:
    /// poll every 3s while a merge/commit is pending (the runner's outcome is ≤1 heartbeat away),
    /// every 5s while the session is live (so a mid-turn diff appears without waiting for turn-end),
    /// and otherwise stay idle — re-checking cheaply so a user-triggered commit/merge (which flips
    /// the status to pending) is picked up. Owned by `ConsoleModel` and cancelled when the session
    /// loses focus (`stopStreaming`), not tied to the bar view's lifecycle — see `startStreaming`.
    func startPolling() async {
        await loadDetail()
        while !Task.isCancelled {
            let pending = detail?.mergeStatus == "pending" || detail?.commitStatus == "pending"
            let repairRunning = detail?.mergeRepairSession?.effectiveRunState == .queued
                || detail?.mergeRepairSession?.effectiveRunState == .running
            // The server checks the recovery once a repair round ends: read on until that check shows.
            let repairCheck = detail.map { MergeRepairRow.awaitsCheck($0) } ?? false
            let live = isSessionLive()
            guard pending || live || repairRunning || repairCheck else {
                // Settled + terminal: nothing to fetch. Wait, then re-evaluate — an action that sets
                // pending (below) will make the next pass enter the 3s outcome poll.
                await VisibilityGate.app.pause(3)
                continue
            }
            // Not while the app cannot be seen; shown again, it reads at once.
            await VisibilityGate.app.pause(pending ? 3 : 5)
            if Task.isCancelled { break }
            await loadDetail()
        }
    }

    func loadDiff() async {
        guard !sessionID.isEmpty else { return }

        // A sheet can be dismissed and reopened while URLSession is still completing the old GET.
        // Only the newest invocation may publish data or clear the visible loading state.
        diffLoadGeneration &+= 1
        let generation = diffLoadGeneration
        diffLoading = true
        diffRefreshing = false
        defer {
            if generation == diffLoadGeneration {
                diffLoading = false
                diffRefreshing = false
            }
        }

        do {
            let patches = try await api.diff(sessionID: sessionID).patches
            guard ownsDiffLoad(generation) else { return }
            diff = patches
        } catch {
            return // keep the last good snapshot, as before
        }

        // Heartbeats can publish a changed-file row before the turn-boundary patch snapshot exists.
        // For a live session, ask its runner for a consistent snapshot now and poll until it lands.
        guard shouldRefreshDiff else { return }
        diffLoading = false
        diffRefreshing = true
        // The POST can reach the server even if its response is lost. Match web by polling anyway;
        // a failed/no-op refresh simply exhausts the same bounded window and falls back gracefully.
        try? await api.refreshDiff(sessionID: sessionID)

        for _ in 0..<Self.diffRefreshPolls {
            await VisibilityGate.app.pause(Self.diffRefreshInterval)
            if Task.isCancelled { return }
            // Fetch once even if the session just became terminal: turn completion may have
            // published the final committed patch while we were sleeping.
            guard ownsDiffLoad(generation) else { return }
            guard let patches = try? await api.diff(sessionID: sessionID).patches else { continue }
            guard ownsDiffLoad(generation) else { return }
            diff = patches
            // The runner publishes changedFiles and patches together, but they live behind two
            // client endpoints. Refresh the summary too so removed/renamed paths and a just-ended
            // session are evaluated against the same recomputation.
            await loadDetail()
            guard ownsDiffLoad(generation) else { return }
            if !shouldRefreshDiff { return }
        }
    }

    private var canRefreshLiveDiff: Bool {
        // `detail` is authoritative on a cold-opened session. Fall back to the console only for an
        // older/slim server response that omitted status entirely.
        if let status = detail?.effectiveRunStatus { return status.isLive }
        return isSessionLive()
    }

    private var shouldRefreshDiff: Bool {
        WorktreeBarLogic.shouldRefreshDiff(isLive: canRefreshLiveDiff,
                                           changedFiles: detail?.changedFiles ?? [], patches: diff)
    }

    private func ownsDiffLoad(_ generation: Int) -> Bool {
        generation == diffLoadGeneration && !Task.isCancelled
    }

    /// File bytes are intentionally never retained by the worktree model: reopening a preview or
    /// retrying it must read the current file, even when its relative path has not changed.
    func readFile(path: String) async throws -> Data {
        try await api.sessionWorktreeFile(sessionID: sessionID, path: path)
    }

    func commit() async {
        busy = true
        defer { busy = false }
        do { try await api.commit(sessionID: sessionID) }
        catch { onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleCommitStartFailed), error: error, l10n: l10n, key: "commit")); return }
        accepted(.commit)
        // Reflect the pending commit immediately; the poll loop then follows the runner's outcome.
        await loadDetail()
    }

    func merge(target: String?) async {
        busy = true
        defer { busy = false }
        do { try await api.merge(sessionID: sessionID, targetBranch: target) }
        catch {
            let headline = target.map { l10n.t(OrbitL10n.Sessions.consoleMergeStartFailedInto, ["target": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.consoleMergeStartFailed)
            onOutcome(Self.failure(headline, error: error, l10n: l10n, key: "merge"))
            return
        }
        accepted(.merge)
        await loadDetail()
    }

    func recoverMerge(action: String, previewID: String?) async {
        guard let recovery = detail?.mergeRecovery else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.merge(sessionID: sessionID, targetBranch: recovery.targetBranch,
                                recoveryAction: action, previewId: previewID)
        } catch { onOutcome(Self.failure(l10n.t(OrbitL10n.Projects.worktreeRecoveryStartFailed), error: error, l10n: l10n)); return }
        // A preview only checks again, and the review sheet shows what it found — web follows every
        // recovery step to a result card but that one.
        if action != "preview" { accepted(.merge) }
        await loadDetail()
    }

    func repairRecovery(preparePR: Bool) async -> String? {
        busy = true
        defer { busy = false }
        do {
            let session = try await api.createMergeRepair(sessionID: sessionID, preparePR: preparePR)
            await loadDetail()
            return session.id
        } catch { onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleRepairFailed), error: error, l10n: l10n)); return nil }
    }

    /// Adopt the worktree's actual HEAD branch (after an in-worktree `git checkout -b`) as the
    /// session's tracked branch, so Merge/diff act on the real work instead of a stale "In main".
    /// Pure server-side re-point; reload so the bar re-derives (the divergence flag clears).
    func adopt() async {
        busy = true
        defer { busy = false }
        do { try await api.adoptBranch(sessionID: sessionID) }
        catch { onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleTrackFailed), error: error, l10n: l10n)); return }
        onOutcome(ToastRequest(message: l10n.t(OrbitL10n.Projects.worktreeNowTracking)))
        await loadDetail()
    }

    /// Close a failed merge's section (its ✕): the server clears the stored failure, so it stays closed
    /// on every client, and the reload puts Merge (or "In main") back in the bar. Nothing in git changes.
    func dismissMergeFailure() async {
        busy = true
        defer { busy = false }
        do { try await api.dismissMergeFailure(sessionID: sessionID) }
        catch { onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleDismissMergeFailed), error: error, l10n: l10n)); return }
        await loadDetail()
    }

    /// Resolve a merge conflict in-session: revive the session so its own agent rebases the branch
    /// onto the target that conflicted and fixes the conflicts (it has the context for its own
    /// changes). The resume clears the stale mergeStatus server-side, so the bar offers Merge again
    /// once it's done. Same prompt web sends from `resolveMut`.
    func resolveInSession(branch: String, target: String) async {
        busy = true
        defer { busy = false }
        let content = "Rebase this branch onto the latest \(target) and resolve any conflicts.\n\n"
            + "You're in this session's isolated git worktree, checked out on \(branch). "
            + "Run git rebase \(target) — it may stop on conflicts. For each, resolve every conflict "
            + "using your knowledge of the changes made on this branch, git add the resolved "
            + "files, then git rebase --continue, repeating until the rebase completes. Do not "
            + "push. Once the rebase finishes, the branch can be merged into \(target) cleanly from "
            + "the status bar above the composer."
        do {
            _ = try await api.resume(sessionID: sessionID,
                                     ResumeRequest(clientTurnId: UUID().uuidString, content: content,
                                                   kind: "message"))
            onOutcome(ToastRequest(message: l10n.t(OrbitL10n.Projects.worktreeResumingToResolve),
                                   tone: .info))
        } catch {
            onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleConflictFailed), error: error, l10n: l10n))
            return
        }
        await loadDetail()
    }

    /// Hand a failed commit to the session: its own agent can see what refused the commit (a held
    /// index.lock, most often), clear it and commit — what the runner will not do unasked. The resume
    /// clears the settled commit error server-side, so the bar offers Commit afresh meanwhile. Same
    /// prompt web sends from `resolveCommitMut`.
    func resolveCommitInSession(branch: String, why: String) async {
        busy = true
        defer { busy = false }
        // The agent reads the prompt, so it quotes the failure in English whatever language the bar showed it in.
        let englishWhy = detail.flatMap {
            WorktreeBarLogic.commitFailure(commitStatus: $0.commitStatus, commitError: $0.commitError,
                                           commitResultMessage: $0.commitResultMessage)?.why
        } ?? why
        let content = WorktreeBarLogic.resolveCommitPrompt(branch: branch, why: englishWhy)
        do {
            _ = try await api.resume(sessionID: sessionID,
                                     ResumeRequest(clientTurnId: UUID().uuidString, content: content,
                                                   kind: "message"))
            onOutcome(ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleCommitHanded), tone: .info))
        } catch {
            onOutcome(Self.failure(l10n.t(OrbitL10n.Sessions.consoleCommitHandFailed), error: error, l10n: l10n))
            return
        }
        await loadDetail()
    }

    private func accepted(_ kind: PendingSessionOperations.Kind) {
        acceptedCount += 1
        onAccepted(kind)
    }

    /// A failed merge or commit picked up again gets a progress pill saying it's under way. Results
    /// aren't reported here: this poll stops with the console's focus, and a result read on returning
    /// would be a late one — `ConsoleRegistry` follows the request to `resultCard` instead, whose card
    /// carries the same key and so takes the pill's place.
    private func surfaceRetry(from old: SessionDetail?, to new: SessionDetail) {
        guard let old else { return }
        if (old.mergeStatus == "conflict" || old.mergeStatus == "error"), new.mergeStatus == "pending" {
            onOutcome(ToastRequest(message: l10n.t(OrbitL10n.Projects.worktreeMergingInto,
                                                   ["target": .text(new.mergeTarget ?? "main")]), tone: .info,
                                   key: "merge", inProgress: true))
            return
        }
        if old.commitStatus == "error", new.commitStatus == "pending" {
            onOutcome(ToastRequest(message: l10n.t(OrbitL10n.Projects.worktreeCommittingChanges), tone: .info,
                                   key: "commit", inProgress: true))
        }
    }

    /// A merge/commit the runner has answered, as the same card web shows for it — same headline,
    /// same tone, same diagnostic line (`WorkspaceView`'s merge/commit notices). "status bar" in web's
    /// copy is this worktree bar; on iOS that phrase would read as the system clock strip, so it's
    /// named here. Nil when there's nothing to report: a Resume cleared the status first.
    static func resultCard(of kind: PendingSessionOperations.Kind, in detail: SessionDetail,
                           l10n: OrbitL10n = OrbitL10n(.en)) -> ToastRequest? {
        switch kind {
        case .merge:
            if let recovery = detail.mergeRecovery {
                return ToastRequest(message: recovery.title,
                                    tone: recovery.code == "READY" ? .info : .warning, key: "merge")
            }
            let target = detail.mergeTarget ?? "main"
            switch detail.mergeStatus {
            case "merged":
                return ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleMergedInto, ["target": .text(target)]), key: "merge")
            case "pull_request":
                // GitHub refused the push to the target, so the runner opened a pull request (design §4.6).
                let notice = WorktreeBarLogic.mergePullRequestNotice(detail.mergePullRequest, target: target, l10n: l10n)
                return ToastRequest(message: notice.headline, detail: notice.detail, tone: .neutral, key: "merge")
            case "conflict":
                let target = WorktreeBarLogic.conflictTarget(
                    mergeTarget: detail.mergeTarget, targets: detail.mergeTargets ?? [],
                    agentDefaultTarget: detail.agent?.defaultMergeTarget)
                return ToastRequest(
                    message: l10n.t(OrbitL10n.Sessions.consoleMergeFailed, ["target": .text(target)]),
                    detail: Self.trimmed(detail.mergeError),
                    tone: .error, key: "merge",
                    mergeConflict: detail.branch.map { ToastMergeConflict(branch: $0, target: target) })
            case "error":
                return ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleMergeFailed, ["target": .text(target)]),
                                    detail: Self.trimmed(detail.mergeError), tone: .error, key: "merge")
            default:
                return nil
            }
        case .commit:
            switch detail.commitStatus {
            case "error":
                // The runner's plain sentence when it gave one, git's words otherwise (web does the same).
                let failure = WorktreeBarLogic.commitFailure(commitStatus: detail.commitStatus,
                                                             commitError: detail.commitError,
                                                             commitResultMessage: detail.commitResultMessage,
                                                             l10n: l10n)
                return ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleCommitFailed), detail: failure?.why, tone: .error, key: "commit")
            case "committed":
                return ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleChangesCommitted),
                                    detail: Self.trimmed(detail.commitResultMessage), key: "commit")
            case "nochange":
                return ToastRequest(message: l10n.t(OrbitL10n.Sessions.consoleNothingToCommit),
                                    detail: Self.trimmed(detail.commitResultMessage),
                                    tone: .neutral, key: "commit")
            default:
                return nil
            }
        }
    }

    /// A failed action as a card: the attempt as the headline, the server's own words underneath.
    /// `key` ties a merge's or a commit's failure to the operation, so a later success clears it.
    private static func failure(_ headline: String, error: Error, l10n: OrbitL10n, key: String? = nil) -> ToastRequest {
        ToastRequest(message: headline, detail: failureDetail(error, l10n: l10n), tone: .error, key: key)
    }

    private static func failureDetail(_ error: Error, l10n: OrbitL10n) -> String? {
        if case APIError.unauthorized = error { return l10n.t(OrbitL10n.Sessions.listSessionExpired) }
        if case APIError.http(_, let body) = error { return apiMessage(from: body) }
        return l10n.t(OrbitL10n.Projects.worktreeCheckConnection)
    }

    private static func trimmed(_ value: String?) -> String? {
        let cleaned = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return cleaned.isEmpty ? nil : cleaned
    }

    private static func apiMessage(from body: String?) -> String? {
        let trimmed = body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return nil }
        guard let data = trimmed.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let json = object as? [String: Any] else {
            return trimmed
        }
        if let message = json["message"] as? String, !message.isEmpty { return message }
        if let messages = json["message"] as? [String], !messages.isEmpty {
            return messages.joined(separator: "\n")
        }
        if let error = json["error"] as? String, !error.isEmpty { return error }
        return trimmed
    }
}

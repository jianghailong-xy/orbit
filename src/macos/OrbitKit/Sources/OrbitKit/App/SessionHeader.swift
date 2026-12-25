import Foundation

extension SessionRunState {
    static func afterRelease(endReason: String?, lastTurnOutcome: SessionTurnOutcome?,
                             workFinished: Bool?, isLanding: Bool = false) -> SessionRunState {
        // A move to another workspace let it go: to its reader it is the idle session it was
        // (`SessionDisplay.releasedByMove`). Still released, so a send resumes it.
        if endReason == SessionDisplay.movedEndReason { return .awaitingInput }
        if workFinished ?? (endReason == "task_done" || (endReason == nil && isLanding)) { return .succeeded }
        if endReason == nil && lastTurnOutcome == .failed { return .failed }
        return .ended
    }
}

extension Session {
    /// The outcome the session's release can establish for the header, list and notifications.
    var releasedRunState: SessionRunState? {
        guard released == true else { return nil }
        return .afterRelease(endReason: endReason, lastTurnOutcome: lastTurnOutcome,
                             workFinished: workFinished, isLanding: isLanding)
    }

    var displayRunState: SessionRunState {
        if let releasedRunState { return releasedRunState }
        if released == false && endReason != nil && lastTurnOutcome == .interrupted {
            return .interrupted
        }
        return effectiveRunState
    }

    /// A held queued turn says On hold — or Account paused, where the server says its paused account holds it. One its
    /// Cloud Runner's memory holds says so (`QueuedMemoryLow`).
    var queueWord: String { localizedQueueWord(OrbitL10n(.en)) }

    func localizedQueueWord(_ l10n: OrbitL10n) -> String {
        guard waitingOn == .hold else {
            return queuedReason == QueuedMemoryLow.reason ? QueuedMemoryLow.title : l10n.t(OrbitL10n.Sessions.displayQueued)
        }
        return (holdReason == .accountPaused ? SessionMark.accountPaused : .onHold).localizedWord(l10n)
    }
}

/// The session console's header text — a 1:1 port of the web Agent console header (`AgentView.tsx`):
/// the session's title over a "run state · lifecycle · when" subtitle
/// ("Running · Open · 3m ago"). Kept in OrbitKit so
/// macOS + iOS share the exact web wording and it's unit-tested. `statusWord` mirrors web's
/// `statusLabel` (its wording agrees with `SessionStatusGlyph`'s tooltip but stays terse for the
/// subtitle); the time half reuses `RelativeTime`.
public enum SessionHeader {
    /// The header title: the session's own title, else its agent's name, else a neutral default —
    /// mirroring web's `selected?.title ?? headAgentName`.
    public static func title(for session: Session?, fallbackAgent: String?,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let t = session?.title, !t.isEmpty { return t }
        if let a = fallbackAgent, !a.isEmpty { return a }
        return l10n.t(OrbitL10n.Sessions.listSession)
    }

    /// The short execution-state word, independent of where the session is filed.
    /// `watching` is the session as an observer: parked with a live watch that will resume it, it
    /// reads "Watching 7 targets" — not "Waiting for your reply", and not a background process.
    /// `machine`, where the caller knows it, is the runner the session runs on, by name: a session held
    /// for the Claude region reads `Anthropic unavailable on {machine}` in place of its queue word (web
    /// `statusLabel`, `claudeRegionHeldWords`).
    public static func statusWord(for s: Session, watching: WatchSessionSummary? = nil,
                                  now: Date = Date(), machine: String? = nil,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        // Somebody waiting on YOU outranks everything else the word could say, and — as in the web
        // `statusLabel` this mirrors — the check sits OUTSIDE the generating gate: an owner
        // confirmation is held open by no turn, so it is still waiting once the conversation parks.
        // Read here rather than per-branch, or a parked session with one waiting would answer
        // "Waiting for your reply" over a question the reader can answer.
        if (s.pendingApprovals ?? 0) > 0 { return waitingWord(for: s, l10n: l10n) }
        // Where "Waiting for your confirmation" would be, while the run's report is still with its
        // reviewer (contract §5 N3): the card is there, but nobody is asking the owner yet. Web
        // parity: `statusLabel`'s `confirmationUnderReview` branch.
        if s.confirmationUnderReview != nil { return OwnerConfirmations.underReview }
        switch s.displayRunState {
        case .queued:
            return ClaudeRegion.heldWords(s, machine: machine, l10n: l10n)
                ?? (RunnerUpdating.holds(s) ? RunnerUpdating.title(s, l10n: l10n)
                    : QueuedCapacity.holds(s) ? QueuedCapacity.title(s, l10n: l10n)
                    : QueuedDiskLow.holds(s) ? QueuedDiskLow.title(l10n) : s.localizedQueueWord(l10n))
        case .running:
            return l10n.t(OrbitL10n.Sessions.displayRunning)
        case .awaitingInput:
            // A turn the runtime started for itself keeps the run state parked for its whole
            // duration, so the parked branch is where it has to be caught (see `isGenerating`).
            if s.isGenerating {
                return l10n.t(OrbitL10n.Sessions.displayRunning)
            }
            // A sub-agent or workflow is the workspace itself still working: it outranks the watch
            // it is parked on and whatever it left running (web `statusLabel`).
            if let n = s.runningSubagentCount, n > 0 { return SessionLine.subagentRunningLabel(n, l10n: l10n) }
            if let watching = parkedOnWatch(s, watching) { return watching.word }
            // Something else will resume it (a wake-up, a retry, a watch this caller holds none
            // of): not waiting for your reply either (web `resumeWords`).
            if s.resumesOnItsOwn, (s.pendingApprovals ?? 0) == 0 { return l10n.t(OrbitL10n.Sessions.displayWaitingToResume) }
            if (s.runningBgCount ?? 0) > 0 { return SessionLine.bgRunningLabel(s.runningBgCount ?? 0, l10n: l10n) }
            return l10n.t(OrbitL10n.Sessions.lineWaitingForReply)
        case .succeeded:
            return s.releasedRunState == .succeeded ? l10n.t(OrbitL10n.Sessions.displayFinished) : l10n.t(OrbitL10n.Sessions.lineSucceeded)
        case .failed:
            // Not "Failed" while the server is still going to re-send it — see `retryPending`.
            if s.retryPending(now: now) { return l10n.t(OrbitL10n.Sessions.displayRetrying) }
            // "Disconnected" is read out of the error's text only for a control plane too old to
            // send `failureReason`: with it, the failure's class says what happened (web
            // `sessionFailedOffline`).
            return s.failureReason == nil && (s.error ?? "").lowercased().contains("offline")
                ? l10n.t(OrbitL10n.Sessions.lineDisconnected) : l10n.t(OrbitL10n.Sessions.displayFailed)
        case .interrupted:
            return l10n.t(OrbitL10n.Sessions.displayInterrupted)
        case .ended, .unknown:
            return l10n.t(OrbitL10n.Sessions.displayEnded)
        }
    }

    /// What a session that is waiting on you says — the one word the console header and the list
    /// row share, in the words of whatever is actually waiting.
    ///
    /// The server names the kind when everything it counted is one kind with words of its own
    /// (`waitingKind`), and then the row says it: an OWNER_CONFIRMED task's run in the confirmation
    /// card's words, one of the four owner items in the words the banner and the card use, so a
    /// person who pressed either arrives where the words came from, a project waiting to be
    /// started in the start card's own `Ready to start`, and one waiting to be recorded done in
    /// `Ready to close` (or `Record as done…`, unasked). An open owner request says its kind's word,
    /// and waiting task moves say `Approve task move` / `Approve N task moves`. Anything else
    /// waiting on you — a blocked tool call, a proposal, a row counting two kinds at once — keeps
    /// the approval wording. Web parity: `waitingLabel` in `WorkspaceView.tsx`, which the
    /// copy-parity test reads.
    public static func waitingWord(for s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let unnamedWord = l10n.t(OrbitL10n.Sessions.lineWaitingForApproval)
        switch s.waitingKind {
        case .ownerConfirmation: return OwnerConfirmations.Words(l10n).waitingForConfirmation
        case .ownerItem:         return NeedsYouLogic.oldestItemWord(s.ownerItems, l10n: l10n) ?? unnamedWord
        // A project its coordinator asked to start: the row says what the card in it asks, not an
        // approval nobody is being asked for.
        case .startRequest:      return StartProject.Words(l10n).readyToStart
        // An OPEN project its coordinator asked to have recorded done, and one that looks finished
        // and was not asked about in time: the two rows web's `waitingLabel` names.
        case .doneRequest:       return ProjectDone.Words(l10n).readyToClose
        case .recordAsDone:      return ProjectDone.Words(l10n).recordAsDoneRow
        // An owner request this session filed (`OWNER_REQUEST`): the row says the request kind's
        // own word — "Decision for you", "Key needed", "Steps for you", "Confirm for you". Two
        // kinds on one row are a mix, and the server names no kind then; the fallback below says
        // what it always did.
        case .ownerRequest:      return s.ownerRequests?.first?.kind.localizedRowWord(l10n) ?? unnamedWord
        // A batch of task moves waiting on this session (`MOVE_REQUEST`): the row counts the moves
        // across every group, and says "Approve task move" / "Approve N task moves" — the same
        // words `@orbit/shared` gives the web row.
        case .moveRequest:
            let moves = (s.taskMoves ?? []).reduce(0) { $0 + $1.count }
            return moves > 0 ? l10n.t(OrbitL10n.Sessions.lineApproveMoves, ["count": .number(moves)]) : unnamedWord
        default:                 return unnamedWord
        }
    }

    /// What a row waiting on you says when the server named no kind, or named one this build has no
    /// words for: somebody is waiting, and this is the row's own long-standing way of saying it.
    static var unnamedWord: String { OrbitL10n(.en).t(OrbitL10n.Sessions.lineWaitingForApproval) }
    /// The words for a wait the server reports that will resume a parked session by itself
    /// (`Session.resumesOnItsOwn`; web `SESSION_ACTIVITY_WORD.WAITING`).
    public static var waitingToResume: String { OrbitL10n(.en).t(OrbitL10n.Sessions.displayWaitingToResume) }

    /// The word the conversation header leads with: the state word from `phase` (`SessionDisplay`;
    /// the header draws the marks after it), else, from an older server, `statusWord`. A coordinator
    /// whose handoff note is being written or whose replacement is running reads "Handing over"
    /// (board 02-2). Only the header: list rows and the menu bar keep `statusWord`.
    public static func headerWord(for s: Session, watching: WatchSessionSummary? = nil,
                                  now: Date = Date(), machine: String? = nil,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if CoordinatorContextActions.locksComposer(s.coordinatorHandoff) {
            return CoordinatorHandoffCopy.badgeHandingOver
        }
        if let state = SessionDisplay.state(s.displayFacts) { return state.localizedWord(l10n) }
        return statusWord(for: s, watching: watching, now: now, machine: machine, l10n: l10n)
    }

    /// The full "run state · lifecycle · when" subtitle. Keeping both dimensions visible prevents
    /// "Succeeded" from being mistaken for Completed. `now` is injectable for deterministic tests.
    /// Returns nil when there's no session to describe (a fresh deep link) so the caller can fall
    /// back to the live stream's status.
    public static func subtitle(for session: Session?, watching: WatchSessionSummary? = nil,
                                now: Date = Date(), machine: String? = nil,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let s = session else { return nil }
        let word = headerWord(for: s, watching: watching, now: now, machine: machine, l10n: l10n)
        let lifecycle = lifecycleWord(for: s, l10n: l10n)
        // The two axes no longer share any vocabulary — a filed session reads "Ended · Completed",
        // which is exactly the split this subtitle exists to show — so there is nothing to collapse.
        let head = "\(word) · \(lifecycle)"
        // Parked on a watch, the "when" that matters is the evaluator's last look at the targets, not
        // the last turn: "Background process running · 3m ago" is the reading this replaces.
        if let watching = parkedOnWatch(s, watching) {
            var parts = [head, watching.progress]
            if let evaluated = watching.lastEvaluated(now: now) { parts.append(evaluated) }
            return parts.joined(separator: " · ")
        }
        if let ts = s.lastTurnAt ?? s.createdAt, let rel = RelativeTime.format(ts, now: now).map(l10n.agoWords) {
            return "\(head) · \(rel)"
        }
        return head
    }

    /// The watch a session is parked on, when that's what its header should say: nothing is
    /// generating and nobody is waiting on you — either of those is the more pressing word.
    private static func parkedOnWatch(_ s: Session, _ watching: WatchSessionSummary?) -> WatchSessionSummary? {
        guard s.effectiveRunState == .awaitingInput, !s.isGenerating, (s.pendingApprovals ?? 0) == 0 else {
            return nil
        }
        return watching
    }

    public static func lifecycleWord(for s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch s.effectiveLifecycleState {
        case .open, .unknown: return l10n.t(OrbitL10n.Common.statusOpen)
        case .completed: return l10n.t(OrbitL10n.Common.statusCompleted)
        case .trash: return l10n.t(OrbitL10n.Common.statusTrash)
        }
    }
}

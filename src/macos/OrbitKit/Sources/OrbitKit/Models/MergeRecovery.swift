import Foundation

public struct MergeRecoveryCommit: Codable, Equatable, Sendable {
    public let sha: String
    public let subject: String
    public let author: String
    public let date: String
    /// Two or more parents. Absent from runners that predate it.
    public let merge: Bool?
    /// In an ALREADY_LANDED check's `landedCommits`: the session's own commit this origin commit
    /// carries — itself, or a copy with the same patch-id. Absent everywhere else.
    public let sourceSha: String?
}

/// Where a commit the push adds comes from (web's `mergeRecoveryCommitOrigin`).
public enum MergeRecoveryCommitOrigin: Equatable, Sendable {
    case localOnly, merge, session

    public var label: String { label(OrbitL10n(.en)) }

    public func label(_ l10n: OrbitL10n) -> String {
        switch self {
        case .localOnly: return l10n.t(OrbitL10n.Projects.mergeRecoveryOriginLocal)
        case .merge: return l10n.t(OrbitL10n.Projects.mergeRecoveryOriginMerge)
        case .session: return l10n.t(OrbitL10n.Projects.mergeRecoveryOriginSession)
        }
    }
}

/// One button of the merge-recovery review sheet.
public struct MergeRecoveryButton: Equatable, Sendable, Identifiable {
    public enum Action: Equatable, Sendable {
        /// Fetch and preview the candidate again (runner `preview`).
        case preview
        /// Push the reviewed candidate (runner `apply`).
        case apply
        /// Bring this machine's checkout up to the target that landed (runner `sync-local`).
        case syncLocal
        /// Start a repair session — to resolve the recovery, or to prepare a PR candidate. The server
        /// hands it to the repair session already on it when there is one that can go on.
        case repair(preparePR: Bool)
        /// Open the repair session at work on the recovery.
        case openRepair
        /// Done on an ALREADY_LANDED check: the server records the session merged and clears the
        /// recovery (`confirm-landed`). Nothing is pushed.
        case confirmLanded
    }
    public let title: String
    public let action: Action
    /// A state rather than a step — "Checking…" — drawn with a spinner and never pressable.
    public let waiting: Bool
    public var id: String { title }
    public init(title: String, action: Action, waiting: Bool = false) {
        self.title = title
        self.action = action
        self.waiting = waiting
    }
}

/// What the review sheet offers in a state: the step the state asks for (prominent, pinned at the
/// sheet's foot), the other steps pinned under it, and checking again as the header's link
/// whenever checking isn't the step itself — with one sentence under them when what happens next
/// needs no step at all.
public struct MergeRecoveryButtons: Equatable, Sendable {
    public let primary: MergeRecoveryButton?
    public let secondary: [MergeRecoveryButton]
    public let headerCheck: MergeRecoveryButton?
    public let note: String?
    public init(primary: MergeRecoveryButton?, secondary: [MergeRecoveryButton], headerCheck: MergeRecoveryButton?,
                note: String? = nil) {
        self.primary = primary
        self.secondary = secondary
        self.headerCheck = headerCheck
        self.note = note
    }
}

public struct MergeRecovery: Codable, Equatable, Sendable {
    public struct Check: Codable, Equatable, Sendable {
        public let status: String
        public let output: String?
        public let command: String?
        public let timeoutSeconds: Int?
    }
    public let code: String
    public let targetBranch: String
    public let repoRoot: String?
    public let previewId: String?
    public let sourceSha: String?
    public let localSha: String?
    public let remoteSha: String?
    public let candidateSha: String?
    public let candidateTreeSha: String?
    public let rebaseBaseSha: String?
    public let repairBranch: String?
    public let repairWorktree: String?
    public let phase: String?
    public let conflicts: [String]?
    public let localCommits: [MergeRecoveryCommit]?
    public let remoteCommits: [MergeRecoveryCommit]?
    /// Exactly what the push adds to origin/<target>, newest first. Absent from older runners and
    /// past the runner's commit cap; the sheet then lists the local-only commits alone.
    public let pushCommits: [MergeRecoveryCommit]?
    /// ALREADY_LANDED: the commit on origin/<target> carrying each of this session's commits (its
    /// `sourceSha`), newest first, dated when it reached origin. Absent from older runners.
    public let landedCommits: [MergeRecoveryCommit]?
    public let patch: String?
    public let addsMergeCommit: Bool?
    public let checkedAt: String?
    public let check: Check?

    public var ready: Bool {
        let shas = [sourceSha, localSha, remoteSha, candidateSha, candidateTreeSha].compactMap { $0 }
        return code == "READY" && !(previewId ?? "").isEmpty && patch != nil && ["passed", "unconfigured"].contains(check?.status ?? "")
            && shas.count == 5 && shas.allSatisfy(Self.isFullSha)
    }

    /// Whether Done may close this recovery (web's `mergeRecoveryConfirmable`): a check that found
    /// every one of the session's commits already on origin, naming the source it checked and the
    /// previewId it was stored under.
    public var confirmable: Bool {
        code == "ALREADY_LANDED" && !(previewId ?? "").isEmpty && sourceSha.map(Self.isFullSha) == true
    }

    private static func isFullSha(_ sha: String) -> Bool {
        sha.count == 40 && sha.unicodeScalars.allSatisfy { CharacterSet(charactersIn: "0123456789abcdef").contains($0) }
    }

    public var title: String { title(OrbitL10n(.en)) }

    public func title(_ l10n: OrbitL10n) -> String {
        let branch: [String: OrbitL10n.Argument] = ["branch": .text(targetBranch)]
        if code == "LOCAL_SYNC_PENDING" { return l10n.t(OrbitL10n.Projects.mergeRecoveryLocalSyncPending, branch) }
        if ready { return l10n.t(OrbitL10n.Projects.mergeRecoveryReviewSync, branch) }
        if code == "CONFLICT" {
            return phase == "TARGET_SYNC" ? l10n.t(OrbitL10n.Projects.mergeRecoverySyncConflicts, branch)
                : l10n.t(OrbitL10n.Projects.mergeRecoveryChangesConflict)
        }
        if code == "REPAIR_IN_PROGRESS" { return l10n.t(OrbitL10n.Projects.mergeRecoveryUnfinished) }
        if code == "ALREADY_LANDED" { return l10n.t(OrbitL10n.Projects.mergeRecoveryAlreadyOn, branch) }
        if code == "PREVIEW_CHANGED" { return l10n.t(OrbitL10n.Projects.mergeRecoveryBranchesChanged) }
        if code == "FETCH_FAILED" { return l10n.t(OrbitL10n.Projects.mergeRecoveryFetchFailed) }
        if ["PUSH_FAILED", "REMOTE_NOT_VERIFIED"].contains(code) { return l10n.t(OrbitL10n.Projects.mergeRecoveryPushUnconfirmed) }
        return l10n.t(OrbitL10n.Projects.mergeRecoveryNeedsSync, branch)
    }

    /// Local-only first: an unpublished local merge is still unpublished.
    public func origin(of commit: MergeRecoveryCommit) -> MergeRecoveryCommitOrigin {
        if localCommits?.contains(where: { $0.sha == commit.sha }) == true { return .localOnly }
        return commit.merge == true ? .merge : .session
    }

    /// The push's commits the sheet lists inline: every local-only and merge commit — what the review
    /// is for — and this session's first few; the rest wait behind one row. Git log's order.
    public func inlinePushCommits(sessionLimit: Int = 5) -> (shown: [MergeRecoveryCommit], hidden: Int) {
        var sessions = 0
        let all = pushCommits ?? []
        let shown = all.filter { commit in
            guard origin(of: commit) == .session else { return true }
            sessions += 1
            return sessions <= sessionLimit
        }
        return (shown, all.count - shown.count)
    }

    /// Local target against origin/target, once a check has listed both sides (web's
    /// `mergeRecoveryTargetRelation`). The runner leaves an empty list out, so two absent lists only
    /// mean "same" when the tips agree; otherwise they went unread.
    public var targetRelation: String? { targetRelation(OrbitL10n(.en)) }

    public func targetRelation(_ l10n: OrbitL10n) -> String? {
        guard let localSha, let remoteSha,
              localSha == remoteSha || localCommits != nil || remoteCommits != nil else { return nil }
        let ahead = localSha == remoteSha ? 0 : localCommits?.count ?? 0
        let behind = localSha == remoteSha ? 0 : remoteCommits?.count ?? 0
        let args: [String: OrbitL10n.Argument] = [
            "branch": .text(targetBranch), "ahead": .text(String(ahead)), "behind": .text(String(behind)),
        ]
        switch (ahead, behind) {
        case (0, 0): return l10n.t(OrbitL10n.Projects.mergeRecoveryMatches, args)
        case (_, 0): return l10n.t(OrbitL10n.Projects.mergeRecoveryAhead, args)
        case (0, _): return l10n.t(OrbitL10n.Projects.mergeRecoveryBehind, args)
        default: return l10n.t(OrbitL10n.Projects.mergeRecoveryAheadBehind, args)
        }
    }

    /// How the push lands, under the commits it adds.
    public var landingNote: String { landingNote(OrbitL10n(.en)) }

    public func landingNote(_ l10n: OrbitL10n) -> String {
        let branch: [String: OrbitL10n.Argument] = ["branch": .text(targetBranch)]
        let local = localCommits?.count ?? 0
        return l10n.t(addsMergeCommit == true ? OrbitL10n.Projects.mergeRecoveryJoins : OrbitL10n.Projects.mergeRecoveryFastForward,
                      branch)
            + (local == 0 ? "" : l10n.t(OrbitL10n.Projects.mergeRecoveryIncludesLocal, ["count": .number(local)]))
    }

    /// The sheet's closing note: what the check proved and, for a ready candidate, the way to a PR.
    /// It speaks of local-only commits only when some go out and no push list has said so already.
    public var reviewNote: String? { reviewNote(OrbitL10n(.en)) }

    public func reviewNote(_ l10n: OrbitL10n) -> String? {
        var parts: [String] = []
        if let check {
            parts.append(l10n.t(check.status == "unconfigured" ? OrbitL10n.Projects.mergeRecoveryCheckUnconfigured
                                : check.status == "passed" ? OrbitL10n.Projects.mergeRecoveryCheckPassed
                                : OrbitL10n.Projects.mergeRecoveryCheckFailed))
        }
        if ready {
            if (pushCommits ?? []).isEmpty, localCommits?.isEmpty == false {
                // The catalog's sentence follows another on web, so it leads with a space.
                parts.append(l10n.t(OrbitL10n.Projects.mergeRecoveryPushesLocalOnly).trimmingCharacters(in: .whitespaces))
            }
            parts.append(l10n.t(OrbitL10n.Projects.mergeRecoveryLinearHistoryNote))
        }
        // English sentences are spaced; Chinese ones end in their own full stop.
        return parts.isEmpty ? nil : parts.joined(separator: l10n.language == .en ? " " : "")
    }

    /// The heading over `conflicts`: an unfinished repair lists the files it left unresolved.
    public var conflictsTitle: String { conflictsTitle(OrbitL10n(.en)) }

    public func conflictsTitle(_ l10n: OrbitL10n) -> String {
        l10n.t(code == "REPAIR_IN_PROGRESS" ? OrbitL10n.Projects.mergeRecoveryStillUnresolved : OrbitL10n.Projects.mergeRecoveryConflicts)
    }

    /// Under the conflicts of a check that carried a finished repair onto targets that moved since. A
    /// carried repair keeps the branch an earlier check named after its own previewId; a target
    /// synchronization conflict on it can only come from the new commits. On SOURCE_REPLAY it can be a
    /// fresh conflict with nothing moved, so it says nothing there.
    public var targetMovedNote: String? { targetMovedNote(OrbitL10n(.en)) }

    public func targetMovedNote(_ l10n: OrbitL10n) -> String? {
        guard code == "CONFLICT", phase == "TARGET_SYNC", repairBranch != "orbit/recovery/\(previewId ?? "")" else {
            return nil
        }
        // No conflicts listed still reads as the one file.
        return l10n.t(OrbitL10n.Projects.mergeRecoveryMovedAfterRepair,
                      ["branch": .text(targetBranch), "count": .number(max(conflicts?.count ?? 0, 1))])
    }

    // MARK: ALREADY_LANDED

    /// What ALREADY_LANDED says under its title: the day the last of this session's changes reached
    /// origin (web's panel says the same).
    public func landedSummary(now: Date = Date(), timeZone: TimeZone = .current,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let newest = (landedCommits ?? []).compactMap { c in RelativeTime.parse(c.date).map { (c, $0) } }
            .max { $0.1 < $1.1 }?.0
        let nothingLeft = l10n.t(OrbitL10n.Projects.mergeRecoveryNothingLeft)
        guard let day = newest.flatMap({ Self.day($0.date, now: now, timeZone: timeZone, l10n: l10n) }) else {
            return nothingLeft
        }
        return l10n.t(OrbitL10n.Projects.mergeRecoveryReached, ["branch": .text(targetBranch), "date": .text(day)])
            + nothingLeft
    }

    /// A landed commit's line leads with the day it reached origin: "Merged Oct 11".
    public static func mergedDay(_ commit: MergeRecoveryCommit, now: Date = Date(),
                                 timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.mergeRecoveryMergedOn,
               ["date": .text(day(commit.date, now: now, timeZone: timeZone, l10n: l10n) ?? commit.date)])
    }

    /// "Oct 11", with the year when it isn't this one — in English the runner page's own day, otherwise
    /// dated the reader's way.
    private static func day(_ iso: String, now: Date, timeZone: TimeZone, l10n: OrbitL10n) -> String? {
        guard l10n.language != .en else { return RunnerPageFormat.day(iso, now: now, timeZone: timeZone) }
        guard let at = RelativeTime.parse(iso) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let sameYear = calendar.component(.year, from: at) == calendar.component(.year, from: now)
        return l10n.formatDate(at, template: sameYear ? "MMMd" : "yMMMd", timeZone: timeZone)
    }

    /// Under the landed commits when they are copies, not the session's own commits: matched by
    /// patch-id because the branch was rewritten after they merged.
    public var landedByContentNote: String? { landedByContentNote(OrbitL10n(.en)) }

    public func landedByContentNote(_ l10n: OrbitL10n) -> String? {
        let landed = landedCommits ?? []
        guard landed.contains(where: { $0.sourceSha != nil && $0.sourceSha != $0.sha }) else { return nil }
        return l10n.t(OrbitL10n.Projects.mergeRecoveryMatchedByContent, ["count": .number(landed.count)])
    }

    /// Under the branches when the local target has commits of its own: Done leaves them where they are.
    public var landedLocalNote: String? { landedLocalNote(OrbitL10n(.en)) }

    public func landedLocalNote(_ l10n: OrbitL10n) -> String? {
        let n = localCommits?.count ?? 0
        guard n > 0 else { return nil }
        return l10n.t(OrbitL10n.Projects.mergeRecoveryLocalOwn, ["branch": .text(targetBranch), "count": .number(n)])
    }

    /// The review sheet's buttons — the same steps, titles and gates the inline card had (and web's
    /// `MergeRecoveryPanel` has), arranged around the one the state asks for. An older runner can't
    /// recover, so it gets none. With a repair session on the recovery, it leads: while it works, the
    /// step is to look at it; while the server checks what it did, there is none; after, the step the
    /// check asks for goes back to that session when it can go on (a failed one is replaced).
    public func buttons(supported: Bool, repair: MergeRepairRow? = nil,
                        l10n: OrbitL10n = OrbitL10n(.en)) -> MergeRecoveryButtons {
        func t(_ key: String) -> String { l10n.t(key, ["branch": .text(targetBranch)]) }
        guard supported else { return MergeRecoveryButtons(primary: nil, secondary: [], headerCheck: nil) }
        if code == "LOCAL_SYNC_PENDING" {
            return MergeRecoveryButtons(primary: MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoverySyncLocal), action: .syncLocal),
                                        secondary: [], headerCheck: nil)
        }
        if repair?.state == .running {
            return MergeRecoveryButtons(primary: MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryOpenRepair), action: .openRepair),
                                        secondary: [], headerCheck: nil, note: t(OrbitL10n.Projects.mergeRecoveryChecksAgain))
        }
        if repair?.checking == true {
            return MergeRecoveryButtons(primary: MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryChecking), action: .preview, waiting: true),
                                        secondary: [], headerCheck: nil)
        }
        if confirmable {
            return MergeRecoveryButtons(primary: MergeRecoveryButton(title: l10n.t(OrbitL10n.Common.done), action: .confirmLanded),
                                        secondary: [], headerCheck: nil)
        }
        let check = MergeRecoveryButton(title: t(previewId == nil ? OrbitL10n.Projects.mergeRecoveryCheckAndRepair
                                                                   : OrbitL10n.Projects.mergeRecoveryCheckAgain), action: .preview)
        let resolve = MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryResolveInRepair), action: .repair(preparePR: false))
        let preparePR = MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryPreparePr), action: .repair(preparePR: true))
        let repairs = repairWorktree == nil ? [] : ready ? [preparePR] : [resolve, preparePR]
        if ready {
            return MergeRecoveryButtons(primary: MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoverySyncAndMerge), action: .apply),
                                        secondary: repairs, headerCheck: check)
        }
        if ["PUSH_FAILED", "REMOTE_NOT_VERIFIED"].contains(code) {
            return MergeRecoveryButtons(
                primary: MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryRetryCandidate), action: .apply),
                secondary: repairs, headerCheck: check)
        }
        let continues = repair?.continues == true
        if code == "CONFLICT", repairWorktree != nil {
            return MergeRecoveryButtons(
                primary: continues ? MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryContinueRepair), action: .repair(preparePR: false)) : resolve,
                secondary: [preparePR], headerCheck: check)
        }
        if code == "REPAIR_IN_PROGRESS", repair != nil {
            return MergeRecoveryButtons(
                primary: continues ? MergeRecoveryButton(title: t(OrbitL10n.Projects.mergeRecoveryReplyInRepair), action: .repair(preparePR: false)) : resolve,
                secondary: [], headerCheck: check)
        }
        return MergeRecoveryButtons(primary: check, secondary: repairs, headerCheck: nil)
    }
}

/// The repair session's row on the review sheet — the design board's six states (docs/mocks/
/// merge-recovery-repair-loop-ios.html): what the repair is doing, or what the check of its last round
/// found. The server checks the recovery again whenever a repair round ends (S1); this only reads it.
/// Web's `MergeRecoveryPanel` derives the same states.
public struct MergeRepairRow: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case running
        /// Its round is over and the server's check of it is under way or owed.
        case checking
        case ready(checkedAt: String)
        case conflicts(Int, checkedAt: String)
        /// It stopped with the repair unfinished (REPAIR_IN_PROGRESS): what it last said, and when.
        case needsReply(said: String?, at: String?)
        case failed(String?)
        /// Over, and no check has seen its last round: a server that does not check by itself, or a
        /// check it did not queue. Checking again is the owner's (the header's link).
        case unchecked
        /// Over and checked, with an answer the sheet's title gives (diverged targets, a failed fetch…).
        case finished(checkedAt: String?)
    }

    public let id: String
    public let title: String?
    public let state: State
    /// The server is checking the recovery (a preview in flight), or owes it a check once this
    /// session's own turn ends (`mergeRepairTurnEndedAt`). The sheet waits on it.
    public let checking: Bool

    /// Nil without a repair session or a recovery, and once the session is found already on origin:
    /// nothing is left to repair then.
    public init?(detail d: SessionDetail) {
        guard let repair = d.mergeRepairSession, let r = d.mergeRecovery, r.code != "ALREADY_LANDED" else { return nil }
        id = repair.id
        title = repair.title
        checking = (d.mergeStatus == "pending" && d.mergeRecoveryAction == "preview") || d.mergeRepairTurnEndedAt != nil
        let run = repair.effectiveRunState
        if run == .queued || run == .running { state = .running; return }
        if run == .failed { state = .failed(repair.error); return }
        if checking { state = .checking; return }
        guard Self.checkedSince(repair, r) else { state = .unchecked; return }
        if r.code == "REPAIR_IN_PROGRESS" {
            state = .needsReply(said: repair.lastAssistantText, at: Self.roundEnded(repair))
        } else if r.ready, let at = r.checkedAt {
            state = .ready(checkedAt: at)
        } else if r.code == "CONFLICT", let n = r.conflicts?.count, n > 0, let at = r.checkedAt {
            state = .conflicts(n, checkedAt: at)
        } else {
            state = .finished(checkedAt: r.checkedAt)
        }
    }

    /// Whether the session can take the recovery's next step itself: any but a failed one, which the
    /// server replaces with a new repair session (S2).
    public var continues: Bool {
        if case .failed = state { return false }
        return true
    }

    /// When the repair's last round ended: its last turn, or its finish.
    private static func roundEnded(_ repair: MergeRepairSession) -> String? { repair.lastTurnAt ?? repair.finishedAt }

    /// Whether the recovery was checked after the repair's last round ended. A server that predates
    /// `lastTurnAt` can't say, which reads as no. The runner stamps `checkedAt` in whole seconds, so the
    /// round's end is compared at that grain.
    private static func checkedSince(_ repair: MergeRepairSession, _ r: MergeRecovery) -> Bool {
        guard let ended = roundEnded(repair).flatMap(RelativeTime.parse),
              let checked = r.checkedAt.flatMap(RelativeTime.parse) else { return false }
        return checked.timeIntervalSince1970 >= ended.timeIntervalSince1970.rounded(.down)
    }

    /// Whether the session's detail should keep being read for the check of a repair round: while
    /// one is under way or owed, and for a minute after a round no check has seen yet ended — the
    /// server queues its check as the round ends, a moment a read can fall between (web's
    /// `mergeRepairLoopLive`).
    public static func awaitsCheck(_ d: SessionDetail, now: Date = Date()) -> Bool {
        guard let row = MergeRepairRow(detail: d) else { return false }
        if row.checking { return true }
        guard row.state == .unchecked, let repair = d.mergeRepairSession,
              let ended = roundEnded(repair).flatMap(RelativeTime.parse) else { return false }
        return now.timeIntervalSince(ended) < 60
    }

    public var headline: String { headline(OrbitL10n(.en)) }

    public func headline(_ l10n: OrbitL10n) -> String {
        switch state {
        case .running: return l10n.t(OrbitL10n.Projects.mergeRecoveryRepairRunning)
        case .needsReply: return l10n.t(OrbitL10n.Projects.mergeRecoveryRepairNeedsReply)
        case .failed: return l10n.t(OrbitL10n.Projects.mergeRecoveryRepairFailed)
        default: return l10n.t(OrbitL10n.Projects.mergeRecoveryRepairFinished)
        }
    }

    /// The row's last line: what it is doing, what the check found, what it asked or why it failed.
    public func status(now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        func ago(_ iso: String) -> OrbitL10n.Argument { .text(RelativeTime.format(iso, now: now).map(l10n.agoWords) ?? iso) }
        switch state {
        case .running: return l10n.t(OrbitL10n.Projects.mergeRecoveryRepairRunningNote)
        case .checking: return l10n.t(OrbitL10n.Projects.mergeRecoveryCheckingResult)
        case .ready(let at): return l10n.t(OrbitL10n.Projects.mergeRecoveryCheckedReady, ["ago": ago(at)])
        case .conflicts(let n, let at):
            return l10n.t(OrbitL10n.Projects.mergeRecoveryCheckedConflicts, ["ago": ago(at), "count": .number(n)])
        case .needsReply(let said, let at):
            let words = (said ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard !words.isEmpty else { return nil }
            guard let at else { return l10n.t(OrbitL10n.Projects.mergeRecoveryQuoted, ["text": .text(words)]) }
            return l10n.t(OrbitL10n.Projects.mergeRecoveryAsked, ["text": .text(words), "ago": ago(at)])
        case .failed(let error):
            let why = error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return why.isEmpty ? nil : why
        case .unchecked: return nil
        case .finished(let at): return at.map { l10n.t(OrbitL10n.Projects.mergeRecoveryChecked, ["ago": ago($0)]) }
        }
    }
}

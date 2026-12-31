import Foundation

/// Main checkout Git on macOS and iOS: every word the card, the bar, the review sheet, the result lines
/// and the worktree isolation dialogs show, and every rule deciding what they show. A port of
/// src/shared/src/mainCheckoutGit.ts (docs/main-checkout-git-contract.md, boards
/// docs/mocks/main-checkout-git/01–04); MainCheckoutTests holds it to the shared fixture's exact lines.
/// The words are the shared catalog's `projects.checkout…` messages, in the UI language a caller passes
/// (English by default, which the statics below keep); the views only lay these out.
public enum MainCheckoutCopy {
    public static let fileLimit = 200
    public static let cardVisibleFiles = 8

    /// The fixed words in one UI language (web `mainCheckoutCopy(t)`, `mainCheckoutIdentityCopy(t)`,
    /// `mainCheckoutCardHandledCopy(t)`, and the sheet's own words).
    public struct Words: Sendable {
        let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var label: String { l10n.t(OrbitL10n.Projects.checkoutLabel) }
        public var moveToThisWorktree: String { l10n.t(OrbitL10n.Projects.checkoutMoveToThisWorktree) }
        public var moveToAWorktree: String { l10n.t(OrbitL10n.Projects.checkoutMoveToAWorktree) }
        public var saveAndClean: String { l10n.t(OrbitL10n.Projects.checkoutSaveAndClean) }
        public var saveAndCleanHint: String { l10n.t(OrbitL10n.Projects.checkoutSaveAndCleanHint) }
        public var askAgent: String { l10n.t(OrbitL10n.Projects.checkoutAskAgent) }
        public var askAgentHint: String { l10n.t(OrbitL10n.Projects.checkoutAskAgentHint) }
        public var leaveAsIs: String { l10n.t(OrbitL10n.Projects.checkoutLeaveAsIs) }
        public var review: String { l10n.t(OrbitL10n.Projects.checkoutReview) }
        public var reviewAndCommitShort: String { l10n.t(OrbitL10n.Projects.checkoutReviewAndCommitShort) }
        public var reviewMainCheckout: String { l10n.t(OrbitL10n.Projects.checkoutReviewMainCheckout) }
        public var notShown: String { l10n.t(OrbitL10n.Projects.checkoutNotShown) }
        public var targetOpenedFrom: String { l10n.t(OrbitL10n.Projects.checkoutTargetOpenedFrom) }
        public var targetBusy: String { l10n.t(OrbitL10n.Projects.checkoutTargetBusy) }
        public var cleanUpCheckout: String { l10n.t(OrbitL10n.Projects.checkoutCleanUp) }
        public var discard: String { l10n.t(OrbitL10n.Projects.checkoutDiscard) }
        public var chooseFilesFirst: String { l10n.t(OrbitL10n.Projects.checkoutChooseFilesFirst) }
        public var moreActions: String { l10n.t(OrbitL10n.Projects.checkoutMoreActions) }
        public var cardHandledResult: String { l10n.t(OrbitL10n.Projects.checkoutHandledResult) }
        public var cardHandledGone: String { l10n.t(OrbitL10n.Projects.checkoutHandledGone) }
        public var loading: String { l10n.t(OrbitL10n.Projects.checkoutReading) }
        public var readFailed: String { l10n.t(OrbitL10n.Projects.checkoutCouldntRead) }
        public var binaryFile: String { l10n.t(OrbitL10n.Projects.checkoutBinaryFile) }
        public var patchCut: String { l10n.t(OrbitL10n.Projects.checkoutPatchCut) }
        public var noFiles: String { l10n.t(OrbitL10n.Projects.checkoutNoFiles) }
        public var sending: String { l10n.t(OrbitL10n.Projects.checkoutSending) }
        public var actionFailed: String { l10n.t(OrbitL10n.Projects.checkoutActionFailed) }
        public var notPushed: String { l10n.t(OrbitL10n.Projects.checkoutNotPushedBack) }
        public var identityName: String { l10n.t(OrbitL10n.Projects.checkoutIdentityName) }
        public var identityEmail: String { l10n.t(OrbitL10n.Projects.checkoutIdentityEmail) }
        public var identitySubmit: String { l10n.t(OrbitL10n.Projects.checkoutIdentitySubmit) }
        public var identitySaving: String { l10n.t(OrbitL10n.Projects.checkoutIdentitySaving) }
        public var askPrefix: String { l10n.t(OrbitL10n.Projects.checkoutAskPrefix) }
        public var askPlaceholder: String { l10n.t(OrbitL10n.Projects.checkoutAskPlaceholder) }
        /// The sheet's chrome, which the board leaves to the client.
        public var binary: String { l10n.t(OrbitL10n.Projects.checkoutBinary) }
        public var chosen: String { l10n.t(OrbitL10n.Projects.checkoutChosen) }
        public var notChosen: String { l10n.t(OrbitL10n.Projects.checkoutNotChosen) }
        public var more: String { l10n.t(OrbitL10n.Projects.checkoutMore) }
        public var tryAgain: String { l10n.t(OrbitL10n.Projects.checkoutTryAgain) }
        public var untitled: String { l10n.t(OrbitL10n.Projects.checkoutUntitledSession) }
        public var files: String { l10n.t(OrbitL10n.Projects.checkoutFilesHeader) }
        public var noMessage: String { l10n.t(OrbitL10n.Projects.branchNoMessage) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var close: String { l10n.t(OrbitL10n.Common.close) }
        public var done: String { l10n.t(OrbitL10n.Common.done) }

        /// The Mac window's title: "Main checkout — <workspace>".
        public func windowTitle(_ name: String) -> String {
            l10n.t(OrbitL10n.Projects.checkoutWindowTitle, ["label": .text(label), "name": .text(name)])
        }

        /// The sheet's header: "Checked 12s ago", "Checked 3m ago".
        public func checked(seconds: Int) -> String {
            seconds < 60
                ? l10n.t(OrbitL10n.Projects.checkoutCheckedSeconds, ["count": .text(String(seconds))])
                : l10n.t(OrbitL10n.Projects.checkoutCheckedMinutesShort, ["count": .text(String(seconds / 60))])
        }

        /// A commit's file count: "3 files", or "200+ files" past the runner's cap.
        public func commitFiles(_ n: Int, truncated: Bool) -> String {
            truncated ? l10n.t(OrbitL10n.Projects.branchFilesAtLeast, ["count": .number(n)])
                : MainCheckoutCopy.filesCount(n, l10n: l10n)
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static let label = en.label
    public static let moveToThisWorktree = en.moveToThisWorktree
    public static let moveToAWorktree = en.moveToAWorktree
    public static let saveAndClean = en.saveAndClean
    public static let saveAndCleanHint = en.saveAndCleanHint
    public static let askAgent = en.askAgent
    public static let askAgentHint = en.askAgentHint
    public static let leaveAsIs = en.leaveAsIs
    public static let review = en.review
    public static let reviewAndCommitShort = en.reviewAndCommitShort
    public static let reviewMainCheckout = en.reviewMainCheckout
    public static let notShown = en.notShown
    public static let targetOpenedFrom = en.targetOpenedFrom
    public static let targetBusy = en.targetBusy
    public static let cleanUpCheckout = en.cleanUpCheckout
    public static let discard = en.discard
    public static let chooseFilesFirst = en.chooseFilesFirst
    public static let moreActions = en.moreActions
    /// A handled card's muted line, in place of its Move hint (`MAIN_CHECKOUT_CARD_HANDLED_COPY`).
    public static let cardHandledResult = en.cardHandledResult
    public static let cardHandledGone = en.cardHandledGone
    /// How old a card must be before the heartbeat's checkout can speak for it (`MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS`):
    /// right after the card the heartbeat still reports the checkout from before the turn.
    public static let cardHealthLagSeconds: Double = 120
    /// The sheet's own words, which the board leaves to the client.
    public static let loading = en.loading
    public static let readFailed = en.readFailed
    public static let binaryFile = en.binaryFile
    public static let patchCut = en.patchCut
    public static let noFiles = en.noFiles
    public static let sending = en.sending
    public static let actionFailed = en.actionFailed

    // MARK: counting words

    public static func filesCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutFiles, ["count": .number(n)])
    }

    static func uncommittedFiles(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutUncommittedFiles, ["count": .number(n)])
    }

    public static func shortSha(_ sha: String?) -> String { String((sha ?? "").prefix(7)) }

    /// "a", "a and b", "a, b and c", "a, b, c and 4 more".
    public static func namePaths(_ paths: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if paths.count <= 1 { return paths.first ?? "" }
        let separator = l10n.t(OrbitL10n.Projects.checkoutPathsSeparator)
        if paths.count <= 3 {
            return l10n.t(OrbitL10n.Projects.checkoutPathsAnd,
                          ["paths": .text(paths.dropLast().joined(separator: separator)), "last": .text(paths[paths.count - 1])])
        }
        return l10n.t(OrbitL10n.Projects.checkoutPathsMore,
                      ["paths": .text(paths.prefix(3).joined(separator: separator)), "count": .text(String(paths.count - 3))])
    }

    // MARK: board 01 — the card

    public static func cardTitle(fileCount: Int, truncated: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(truncated ? OrbitL10n.Projects.checkoutCardTitleAtLeast : OrbitL10n.Projects.checkoutCardTitle,
               ["count": .number(fileCount)])
    }

    /// The card's second line as segments: the root (tag 0) and the branch (tag 1) are set in monospace.
    public static func cardSubtitleSegments(root: String, branch: String?,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> [OrbitL10n.Segment] {
        if let branch {
            return l10n.segments(OrbitL10n.Projects.checkoutCardWhere, ["root": .text(root), "branch": .text(branch)])
        }
        return l10n.segments(OrbitL10n.Projects.checkoutCardWhereNoBranch, ["root": .text(root)])
    }

    public static func cardSubtitle(root: String, branch: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let branch {
            return l10n.t(OrbitL10n.Projects.checkoutCardWhere, ["root": .text(root), "branch": .text(branch)])
        }
        return l10n.t(OrbitL10n.Projects.checkoutCardWhereNoBranch, ["root": .text(root)])
    }

    public static func moreFiles(_ hidden: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutMoreFiles, ["count": .text(String(hidden))])
    }

    public static func truncatedNote(limit: Int = fileLimit, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutTruncated, ["limit": .text(String(limit))])
    }

    public static func reviewAndCommit(branch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutReviewAndCommit, ["branch": .text(branch)])
    }

    /// The Move hint as segments: the session's branch (tag 0) is set in monospace.
    public static func moveHintSegments(sessionBranch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [OrbitL10n.Segment] {
        l10n.segments(OrbitL10n.Projects.checkoutMoveHint, ["branch": .text(sessionBranch)])
    }

    public static func moveHint(sessionBranch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutMoveHint, ["branch": .text(sessionBranch)])
    }

    // MARK: board 02 — the review sheet

    public static func chooseFiles(chosen: Int, total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutChooseFiles, ["chosen": .text(String(chosen)), "total": .text(String(total))])
    }

    public static func commitButton(chosen: Int, branch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutCommitFiles, ["count": .number(chosen), "branch": .text(branch)])
    }

    public static func uncommitted(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutUncommitted, ["count": .text(String(n))])
    }

    /// A commit's message (`mainCheckoutDefaultCommitMessage`): the sheet has no box to type one in, so it is named
    /// after the chosen files — base names, and Add or Remove when every file was added or deleted. English in
    /// every UI language: it is written into the repository.
    public static func defaultCommitMessage(_ files: [MainCheckoutFile]) -> String {
        func all(_ status: String) -> Bool { !files.isEmpty && files.allSatisfy { $0.status == status } }
        let verb = all("A") ? "Add" : all("D") ? "Remove" : "Update"
        let names = files.map { $0.path.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? $0.path }
        if names.count <= 3 { return "\(verb) \(namePaths(names))" }
        let more = names.count - 3
        return "\(verb) \(names.prefix(3).joined(separator: ", ")) and \(more) more \(more == 1 ? "file" : "files")"
    }

    public static func discardButton(chosen: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutDiscardFiles, ["count": .number(chosen)])
    }

    /// The review sheet's ⋯ menu: Move acts on the chosen files, so it says how many.
    public static func moveFiles(chosen: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        chosen > 0 ? l10n.t(OrbitL10n.Projects.checkoutMoveFiles, ["count": .number(chosen)])
            : l10n.t(OrbitL10n.Projects.checkoutMoveToAWorktree)
    }

    /// The review sheet's ⋯ menu: Save acts on every uncommitted file, chosen or not, so it says "all" and the
    /// total. A count the runner stopped at is a lower bound, so it is left out.
    public static func saveAllAndClean(total: Int, truncated: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if truncated || total < 1 { return l10n.t(OrbitL10n.Projects.checkoutSaveAndClean) }
        return l10n.t(OrbitL10n.Projects.checkoutSaveAllAndClean, ["count": .number(total)])
    }

    public static func discardTitle(chosen: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutDiscardTitle, ["count": .number(chosen)])
    }

    public static func discardBody(chosen: Int, branch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutDiscardBody, ["count": .number(chosen), "branch": .text(branch)])
    }

    /// "3 uncommitted files", "Clean · 1 commit not pushed", or both.
    public static func barStatus(fileCount: Int, ahead: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [fileCount > 0 ? uncommittedFiles(fileCount, l10n: l10n) : l10n.t(OrbitL10n.Projects.checkoutClean)]
        if ahead > 0 { parts.append(l10n.t(OrbitL10n.Projects.checkoutNotPushed, ["count": .number(ahead)])) }
        return parts.joined(separator: " · ")
    }

    /// The bar's status a phone-width row falls back to: "1 not pushed".
    public static func notPushedShort(_ ahead: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutNotPushedShort, ["count": .text(String(ahead))])
    }

    public static func pushLabel(upstream: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutPushTo, ["upstream": .text(upstream)])
    }

    // MARK: board 02-native — the commits not pushed

    /// The back button of a commit opened from the group.
    public static let notPushed = en.notPushed

    /// The review sheet's group heading: "Not pushed · 4".
    public static func notPushedHeading(_ ahead: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutNotPushedTitle, ["count": .text(String(ahead))])
    }

    /// Under the group: "On develop, not on origin/develop."
    public static func notPushedFooter(branch: String?, upstream: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutOnNotOn,
               ["branch": .text(branch ?? "HEAD"), "upstream": .text(upstream ?? l10n.t(OrbitL10n.Projects.checkoutItsUpstream))])
    }

    /// Past the runner's cap: "and 5 more not listed".
    public static func moreNotListed(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutMoreNotListed, ["count": .text(String(count))])
    }

    /// A folded commit list's way out: "3 more".
    public static func moreCommits(_ hidden: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutMoreCommits, ["count": .text(String(hidden))])
    }

    /// Before Commit and Push when the branch is one a project lands on. It informs; it never blocks.
    public static func managedBranchWarning(projectTitle: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutManagedBranchWarning, ["project": .text(projectTitle)])
    }

    // MARK: board 03 — result lines

    public enum Tone: String, Equatable, Sendable { case ok, refused, waiting }

    /// What a line's link does (`MAIN_CHECKOUT_LINK_ACTIONS`).
    public enum LinkAction: String, Equatable, Sendable, CaseIterable {
        case viewChanges = "view-changes"
        case push
        case openInNewSession = "open-in-new-session"
        case reviewAgain = "review-again"
        case askAgentCombine = "ask-agent-combine"
        case askAgentRebasePush = "ask-agent-rebase-push"
        case cleanUpCheckout = "clean-up-checkout"
        case cancel
    }

    public struct Link: Equatable, Sendable {
        public let action: LinkAction
        public let label: String
    }

    public struct ResultLine: Equatable, Sendable {
        public let tone: Tone
        /// The bold opening of `text`.
        public let lead: String
        /// The whole sentence, lead included.
        public let text: String
        public let link: Link?

        /// `text` past the lead.
        public var rest: String { String(text.dropFirst(lead.count)) }
    }

    /// Who reads the line: the session it is written into.
    public struct LineView: Equatable, Sendable {
        public var sessionId: String?
        /// A move into another session: its title.
        public var targetTitle: String?
        /// false in a Shared session, which has no branch of its own to mention.
        public var isolated: Bool
        /// The reader's, for a clock time. Without one it is written in UTC and says so.
        public var timeZone: TimeZone?

        public init(sessionId: String? = nil, targetTitle: String? = nil, isolated: Bool = true, timeZone: TimeZone? = nil) {
            self.sessionId = sessionId
            self.targetTitle = targetTitle
            self.isolated = isolated
            self.timeZone = timeZone
        }
    }

    private static func nothing(_ kind: MainCheckoutActionKind) -> String {
        switch kind {
        case .move: return OrbitL10n.Projects.checkoutNothingMoved
        case .commit: return OrbitL10n.Projects.checkoutNothingCommitted
        case .push: return OrbitL10n.Projects.checkoutNothingPushed
        case .rescue: return OrbitL10n.Projects.checkoutNothingSaved
        case .discard: return OrbitL10n.Projects.checkoutNothingDiscarded
        case .setIdentity: return OrbitL10n.Projects.checkoutNothingSet
        }
    }

    /// ACTION_FAILED: what git could not do, as its catalog key.
    private static func gitVerb(_ kind: MainCheckoutActionKind) -> String {
        switch kind {
        case .move: return OrbitL10n.Projects.checkoutGitMove
        case .commit: return OrbitL10n.Projects.checkoutGitCommit
        case .push: return OrbitL10n.Projects.checkoutGitPush
        case .rescue: return OrbitL10n.Projects.checkoutGitSave
        case .discard: return OrbitL10n.Projects.checkoutGitDiscard
        case .setIdentity: return OrbitL10n.Projects.checkoutGitSet
        }
    }

    /// GIT_IDENTITY_MISSING: the git write the action needed first.
    private static func identityNeededFor(_ kind: MainCheckoutActionKind) -> String {
        switch kind {
        case .commit, .push, .setIdentity: return OrbitL10n.Projects.checkoutGitCommit
        case .move, .rescue, .discard: return OrbitL10n.Projects.checkoutGitSaveRescue
        }
    }

    private static func cant(_ kind: MainCheckoutActionKind) -> String {
        switch kind {
        case .move: return OrbitL10n.Projects.checkoutCantMove
        case .commit: return OrbitL10n.Projects.checkoutCantCommit
        case .push: return OrbitL10n.Projects.checkoutCantPush
        case .rescue: return OrbitL10n.Projects.checkoutCantSave
        case .discard: return OrbitL10n.Projects.checkoutCantDiscard
        case .setIdentity: return OrbitL10n.Projects.checkoutCantSet
        }
    }

    /// CHECKOUT_BLOCKED: the state in the way, as its sentence's catalog key.
    private static func blockedState(_ state: String?) -> String {
        switch state {
        case "unmerged": return OrbitL10n.Projects.checkoutBlockedUnmerged
        case "merge": return OrbitL10n.Projects.checkoutBlockedMerge
        case "rebase": return OrbitL10n.Projects.checkoutBlockedRebase
        case "revert": return OrbitL10n.Projects.checkoutBlockedRevert
        case "cherry-pick": return OrbitL10n.Projects.checkoutBlockedCherryPick
        default: return OrbitL10n.Projects.checkoutBlockedUnfinished
        }
    }

    /// BRANCH_HELD: "16:36" on the reader's clock, or "14:36 UTC".
    private static func clockTime(_ iso: String, _ timeZone: TimeZone?) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "HH:mm"
        formatter.timeZone = timeZone ?? TimeZone(identifier: "UTC")
        return formatter.string(from: date) + (timeZone == nil ? " UTC" : "")
    }

    private static func remoteOf(_ upstream: String?) -> String {
        let first = upstream?.split(separator: "/", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        return first.isEmpty ? "origin" : first
    }

    private static func line(_ tone: Tone, _ lead: String, _ rest: String, _ link: Link? = nil) -> ResultLine {
        ResultLine(tone: tone, lead: lead, text: lead + rest, link: link)
    }

    /// The one line an action's outcome writes into the session (board 03). Its lead and its rest are
    /// messages of their own; a rest carries the space (or none) its language puts after the lead.
    public static func resultLine(_ r: MainCheckoutActionResult, view: LineView = LineView(),
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> ResultLine {
        typealias P = OrbitL10n.Projects
        func t(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }
        let branch = r.branch ?? "HEAD"
        let upstream = r.upstream ?? "origin/\(branch)"
        let none = t(P.checkoutLead, ["outcome": .text(t(nothing(r.kind)))])
        let cantNow = t(P.checkoutLead, ["outcome": .text(t(cant(r.kind)))])
        let count = OrbitL10n.Argument.number(r.fileCount ?? 0)
        let paths = r.paths ?? []
        let named = namePaths(paths, l10n: l10n)
        let rescueBranch = r.rescueBranch ?? ""
        let runner = r.runnerName ?? t(P.checkoutTheRunner)
        let reason = (r.gitMessage ?? "").isEmpty ? "" : t(P.checkoutGitReason, ["message": .text(r.gitMessage ?? "")])
        func after() -> String {
            (r.remaining ?? 0) > 0
                ? t(P.checkoutAfterRemaining, ["count": .number(r.remaining ?? 0), "branch": .text(rescueBranch)])
                : t(P.checkoutAfterClean, ["branch": .text(rescueBranch)])
        }

        if r.status == "done" {
            switch r.kind {
            case .move:
                let lead: String
                if let title = view.targetTitle, let target = r.targetSessionId, target != view.sessionId {
                    lead = t(P.checkoutMovedInto, ["count": count, "session": .text(title)])
                } else {
                    lead = t(P.checkoutMovedHere, ["count": count])
                }
                return line(.ok, lead, after(), Link(action: .viewChanges, label: t(P.checkoutViewChanges)))
            case .commit:
                return line(.ok, t(P.checkoutCommitted, ["count": count, "branch": .text(branch)]),
                            t(view.isolated ? P.checkoutCommittedRest : P.checkoutCommittedRestShared,
                              ["sha": .text(shortSha(r.head)), "subject": .text(r.subject ?? "")]),
                            Link(action: .push, label: pushLabel(upstream: upstream, l10n: l10n)))
            case .push:
                let lead = t(P.checkoutPushed, ["branch": .text(branch), "remote": .text(remoteOf(upstream))])
                if let before = r.remoteBefore, !before.isEmpty {
                    return line(.ok, lead, t(P.checkoutPushedRange, ["range": .text("\(shortSha(before))..\(shortSha(r.remoteAfter))")]))
                }
                return line(.ok, lead, t(P.checkoutPushedNewBranch, ["sha": .text(shortSha(r.remoteAfter))]))
            case .rescue:
                return line(.ok, t(P.checkoutSaved, ["count": count, "branch": .text(rescueBranch)]),
                            t(P.checkoutSavedRest, ["sha": .text(shortSha(r.head))]),
                            Link(action: .openInNewSession, label: t(P.checkoutOpenInNewSession)))
            case .discard:
                return line(.ok, t(P.checkoutDiscarded, ["count": count]), after())
            case .setIdentity:
                return line(.ok, t(P.checkoutIdentitySaved, ["root": .text(r.root)]),
                            t(P.checkoutIdentitySavedRest, ["runner": .text(runner)]))
            }
        }

        let reviewAgain = Link(action: .reviewAgain, label: t(P.checkoutReviewAgain))
        switch r.code {
        case "FINGERPRINT_STALE":
            return line(.refused, none,
                        paths.isEmpty ? t(P.checkoutStale) : t(P.checkoutStalePaths, ["paths": .text(named)]),
                        reviewAgain)
        case "HEAD_MOVED":
            return line(.refused, none, t(P.checkoutHeadMoved, ["branch": .text(branch), "sha": .text(shortSha(r.head))]),
                        reviewAgain)
        case "MOVE_CONFLICT":
            return line(.refused, none,
                        t(P.checkoutMoveConflict, ["paths": .text(named), "count": .number(paths.count), "branch": .text(branch)]),
                        Link(action: .askAgentCombine, label: t(P.checkoutAskCombine)))
        case "MOVE_SOURCE_CHANGED":
            return line(.refused, t(P.checkoutCopiedNotCleared, ["count": count]),
                        t(P.checkoutChangedWhileMoving, ["paths": .text(named), "branch": .text(rescueBranch)]),
                        Link(action: .reviewAgain, label: t(P.checkoutReviewMainCheckout)))
        case "TARGET_BUSY":
            return line(.refused, none, t(P.checkoutTargetWorking))
        case "CHECKOUT_BLOCKED":
            return line(.refused, cantNow, t(blockedState(r.state)),
                        Link(action: .cleanUpCheckout, label: t(P.checkoutCleanUp)))
        case "DETACHED":
            return line(.refused, cantNow, t(P.checkoutDetached))
        case "NO_HEAD":
            return line(.refused, cantNow, t(P.checkoutNoHead))
        case "NOTHING_TO_PUSH":
            return line(.refused, t(P.checkoutNothingToPush),
                        t(P.checkoutAlreadyOn, ["branch": .text(branch), "upstream": .text(upstream)]))
        case "NO_REMOTE":
            return line(.refused, none, t(P.checkoutNoRemote, ["branch": .text(branch)]))
        case "PUSH_REJECTED":
            let behind = r.behind ?? 0
            return line(.refused, t(P.checkoutPushRejected),
                        behind > 0
                            ? t(P.checkoutPushRejectedBehind, ["upstream": .text(upstream), "count": .number(behind)])
                            : t(P.checkoutPushRejectedCommits, ["upstream": .text(upstream)]),
                        Link(action: .askAgentRebasePush, label: t(P.checkoutAskRebasePush)))
        case "PUSH_AUTH_FAILED":
            return line(.refused, t(P.checkoutPushFailed),
                        t(P.checkoutPushAuthFailed, ["remote": .text(remoteOf(upstream)), "reason": .text(reason)]))
        case "PUSH_FAILED":
            return line(.refused, t(P.checkoutPushFailed),
                        t(P.checkoutPushCouldnt, ["remote": .text(remoteOf(upstream)), "reason": .text(reason)]))
        case "BRANCH_HELD":
            let held = upstream.split(separator: "/", maxSplits: 1).last.map(String.init) ?? branch
            let work: String
            if r.heldFor?.private == true { work = t(P.checkoutHeldPrivate) }
            else if let title = r.heldFor?.title { work = t(P.checkoutHeldWork, ["title": .text(title)]) }
            else { work = t(P.checkoutHeldAnother) }
            guard let until = r.heldUntil, let time = clockTime(until, view.timeZone) else {
                return line(.refused, none, t(P.checkoutBranchHeld, ["branch": .text(held), "work": .text(work)]))
            }
            return line(.refused, none, t(P.checkoutBranchHeldUntil,
                                          ["branch": .text(held), "work": .text(work), "time": .text(time)]))
        case "RESCUE_FAILED":
            return line(.refused, none, t(P.checkoutRescueFailed, ["reason": .text(reason)]))
        case "ACTION_FAILED":
            let action = t(gitVerb(r.kind))
            // A Discard that failed part way: every chosen file is on its rescue branch.
            if let rescue = r.rescueBranch, !rescue.isEmpty {
                return line(.refused, none,
                            t(P.checkoutGitCouldntCopy, ["action": .text(action), "reason": .text(reason), "branch": .text(rescue)]),
                            reviewAgain)
            }
            return line(.refused, none, t(P.checkoutGitCouldnt, ["action": .text(action), "reason": .text(reason)]))
        case "GIT_IDENTITY_MISSING":
            return line(.refused, none,
                        t(P.checkoutIdentityMissing,
                          ["runner": .text(runner), "root": .text(r.root), "action": .text(t(identityNeededFor(r.kind)))]))
        case "ACTION_IN_FLIGHT":
            return line(.refused, none, t(P.checkoutInFlight))
        case "CHECKOUT_NOT_REPORTED":
            return line(.refused, none, t(P.checkoutNotReported, ["runner": .text(runner)]))
        case "RUNNER_OFFLINE":
            return line(.waiting, t(P.checkoutWaitingRunner),
                        t(P.checkoutWaitingRunnerRest, ["runner": .text(runner), "minutes": .text(String(r.minutes ?? 0))]),
                        Link(action: .cancel, label: t(OrbitL10n.Common.cancel)))
        case "TIMEOUT":
            return line(.refused, t(P.checkoutTimedOut),
                        t(P.checkoutTimedOutRest, ["runner": .text(runner), "minutes": .text(String(r.minutes ?? 0))]))
        case "CANCELLED":
            return line(.refused, t(P.checkoutCancelled), t(P.checkoutCancelledRest))
        default:
            return line(.refused, t(P.checkoutLeadAlone, ["outcome": .text(t(nothing(r.kind)))]), "")
        }
    }

    // MARK: the form under a GIT_IDENTITY_MISSING line

    public static let identityName = en.identityName
    public static let identityEmail = en.identityEmail
    public static let identitySubmit = en.identitySubmit
    public static let identitySaving = en.identitySaving

    /// Under the fields: what is written, and where.
    public static func identityNote(root: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.checkoutIdentityNote, ["root": .text(root)])
    }

    public enum IdentityField: Sendable { case name, email }

    /// Why a value can't be git's user.name / user.email, or nil when it can: non-blank, one line.
    public static func identityFieldError(_ field: IdentityField, _ value: String,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return l10n.t(field == .name ? OrbitL10n.Projects.checkoutIdentityEnterName : OrbitL10n.Projects.checkoutIdentityEnterEmail)
        }
        if value.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\0" }) {
            return l10n.t(field == .name ? OrbitL10n.Projects.checkoutIdentityNameOneLine : OrbitL10n.Projects.checkoutIdentityEmailOneLine)
        }
        return nil
    }

    /// Whether a GIT_IDENTITY_MISSING line is answered: a later set_identity on the same checkout is done.
    public static func identityAnswered(_ refusal: MainCheckoutActionResult,
                                        laterResults: [MainCheckoutActionResult]) -> Bool {
        laterResults.contains { $0.kind == .setIdentity && $0.status == "done" && $0.root == refusal.root }
    }

    // "Ask the agent" arms the composer's reply bar (web `mainCheckoutAskPrefix` and friends): the
    // bar names what the send is about, and the prompt rides in front of whatever is typed. The bar is
    // in the UI language; the prompt, which the agent reads, stays English.

    /// What the armed composer's bar says, ahead of what it is about.
    public static let askPrefix = en.askPrefix
    /// What the empty composer asks for while armed: the prompt alone is a whole request.
    public static let askPlaceholder = en.askPlaceholder

    public static func askAboutChangesBanner(root: String, fileCount: Int, truncated: Bool = false,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).askPrefix + l10n.t(truncated ? OrbitL10n.Projects.checkoutAskChangedAtLeast : OrbitL10n.Projects.checkoutAskChanged,
                                       ["count": .number(fileCount), "where": .text(root)])
    }

    public static func combineBanner(paths: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).askPrefix + l10n.t(OrbitL10n.Projects.checkoutAskMoveRefused, ["paths": .text(namePaths(paths, l10n: l10n))])
    }

    public static func rebasePushBanner(branch: String, upstream: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).askPrefix + l10n.t(OrbitL10n.Projects.checkoutAskPushRejected,
                                       ["branch": .text(branch), "upstream": .text(upstream)])
    }

    public static func askAboutChangesPrompt(root: String, paths: [String]) -> String {
        "These files changed in the main checkout \(root) during your last turn, outside this session's worktree: "
            + "\(namePaths(paths)). Look at them and tell me whether they belong to this session's work. "
            + "Don't change anything in the main checkout yet."
    }

    public static func combinePrompt(root: String, paths: [String]) -> String {
        "\(namePaths(paths)) changed both in the main checkout \(root) and in this worktree, in the same lines. "
            + "Bring the main checkout's changes to them into this worktree, combined with yours, "
            + "and tell me what you kept from each side. Leave the main checkout as it is."
    }

    public static func rebasePushPrompt(root: String, branch: String, upstream: String) -> String {
        "Pushing \(branch) from the main checkout \(root) was rejected: \(upstream) has commits it doesn't. "
            + "In \(root), rebase \(branch) onto \(upstream), resolve any conflicts, and push it without force. "
            + "Ask me before you change anything you're unsure of."
    }

    public static func rescuePrompt(rescueBranch: String) -> String {
        "The main checkout's uncommitted changes were saved to \(rescueBranch). "
            + "Look at what that branch holds compared with its parent and tell me what it contains."
    }
}

// MARK: - rules

/// What the Main checkout bar shows above the composer (boards 01⑤ and 02④), read from the
/// workspace's heartbeat counts. Nil: no bar.
public struct MainCheckoutBar: Equatable, Sendable {
    public let branch: String?
    public let status: String
    /// The status a phone-width row falls back to before it truncates: "3 uncommitted", "1 not pushed".
    public let shortStatus: String
    public let fileCount: Int
    public let ahead: Int
    /// The Review button's label; nil when there's nothing to review or no actions.
    public let reviewLabel: String?
    /// "Push to origin/main"; nil when nothing is ahead or no actions.
    public let pushLabel: String?
    /// The dot's tone: amber while the checkout holds uncommitted files.
    public let dirty: Bool
    /// A › after the status: the runner lists the commits it counts (an older runner's snapshot has none).
    public let caret: Bool

    /// The rules:
    /// - a session with no git (`shared-nogit`) has its own notice instead, and no main checkout;
    /// - an older runner reports no counts: unknown, so no bar (never a guessed "clean");
    /// - a clean checkout with nothing to push draws nothing — dirty isn't broken, it's only shown;
    /// - Shared and Worktree sessions alike: both work in or fork from this one checkout;
    /// - without the runner's capability the bar still says what it sees, with no buttons.
    public static func make(health: RunnerRepoHealth?, isolationStatus: String?, isolated: Bool,
                            actionsSupported: Bool, commitsListed: Bool = false,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> MainCheckoutBar? {
        guard isolationStatus != "shared-nogit", let health else { return nil }
        guard health.fileCount != nil || health.ahead != nil else { return nil }
        let files = health.fileCount ?? 0
        let ahead = health.ahead ?? 0
        guard files > 0 || ahead > 0 else { return nil }
        let branch = health.branch
        let upstream = health.upstream ?? branch.map { "origin/\($0)" }
        return MainCheckoutBar(
            branch: branch,
            status: MainCheckoutCopy.barStatus(fileCount: files, ahead: ahead, l10n: l10n),
            shortStatus: files > 0 ? MainCheckoutCopy.uncommitted(files, l10n: l10n)
                : MainCheckoutCopy.notPushedShort(ahead, l10n: l10n),
            fileCount: files,
            ahead: ahead,
            reviewLabel: actionsSupported && files > 0
                ? (isolated ? MainCheckoutCopy.Words(l10n).review : MainCheckoutCopy.Words(l10n).reviewAndCommitShort) : nil,
            pushLabel: actionsSupported && ahead > 0 && files == 0
                ? upstream.map { MainCheckoutCopy.pushLabel(upstream: $0, l10n: l10n) } : nil,
            dirty: files > 0,
            caret: ahead > 0 && commitsListed)
    }
}

/// The review sheet's "Not pushed · N" group (board 02-native B and D; web `CommitList`). Alone when the
/// checkout is clean; below the files, folded to the newest commit and "N more", when it is not.
public struct MainCheckoutNotPushed: Equatable, Sendable {
    public let heading: String
    public let shown: [BranchCommit]
    /// How many of the runner's commits the fold hides ("3 more"); 0 when every listed commit shows.
    public let hidden: Int
    /// Commits past the runner's cap ("and 5 more not listed"); 0 unless `commitsTruncated`.
    public let notListed: Int
    public let footer: String

    /// Nil: nothing to show — no list from the runner (an older runner), or nothing ahead.
    public static func make(snapshot: MainCheckoutSnapshot, expanded: Bool = false,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> MainCheckoutNotPushed? {
        guard let commits = snapshot.commits, !commits.isEmpty else { return nil }
        let fold = !snapshot.files.isEmpty && !expanded
        let shown = fold ? Array(commits.prefix(1)) : commits
        return MainCheckoutNotPushed(
            heading: MainCheckoutCopy.notPushedHeading(max(snapshot.ahead ?? 0, commits.count), l10n: l10n),
            shown: shown,
            hidden: commits.count - shown.count,
            notListed: snapshot.commitsTruncated == true
                ? max((snapshot.ahead ?? commits.count) - commits.count, 0) : 0,
            footer: MainCheckoutCopy.notPushedFooter(branch: snapshot.branch, upstream: snapshot.upstream, l10n: l10n))
    }
}

/// The `main-checkout-changed` card's layout (board 01 B).
public struct MainCheckoutCard: Equatable, Sendable {
    public let title: String
    public let subtitle: String
    public let visibleFiles: [MainCheckoutFile]
    /// "and N more", or nil.
    public let moreFiles: String?
    /// "Orbit stopped counting at 200 files.", or nil.
    public let truncatedNote: String?

    public init(_ notice: MainCheckoutChangedNotice, l10n: OrbitL10n = OrbitL10n(.en)) {
        title = MainCheckoutCopy.cardTitle(fileCount: notice.fileCount, truncated: notice.truncated, l10n: l10n)
        subtitle = MainCheckoutCopy.cardSubtitle(root: notice.root, branch: notice.branch, l10n: l10n)
        visibleFiles = Array(notice.files.prefix(MainCheckoutCopy.cardVisibleFiles))
        let hidden = notice.fileCount - visibleFiles.count
        moreFiles = hidden > 0 ? MainCheckoutCopy.moreFiles(hidden, l10n: l10n) : nil
        truncatedNote = notice.truncated ? MainCheckoutCopy.truncatedNote(l10n: l10n) : nil
    }

    /// Whether the card's buttons are drawn: the runner can act and the person hasn't chosen Leave as is.
    /// A handled card (`handled`) still draws them, disabled, with its line under them.
    public static func showsActions(actionsSupported: Bool, dismissed: Bool) -> Bool {
        actionsSupported && !dismissed
    }

    /// Whether the card is done with (shared `mainCheckoutCardHandled`): `.result` when a Move or Save to a
    /// rescue branch written after it in the same session succeeded for all its files, `.gone` when the
    /// checkout provably holds none of its paths, nil while it is live. A refusal, a partial move or a move of
    /// fewer files keeps it live, and so does a checkout Orbit can't see whole. `listed` is every changed
    /// path the client knows of: a snapshot's files, or the heartbeat's paths (tracked only and capped, so
    /// they settle nothing unless they number `fileCount`). `cardAgeSeconds` is how long ago the card was written: under
    /// `MainCheckoutCopy.cardHealthLagSeconds`, or nil, the checkout is not read.
    public static func handled(_ notice: MainCheckoutChangedNotice, laterResults: [MainCheckoutActionResult],
                               root: String?, fileCount: Int?, truncated: Bool?, listed: [String]?,
                               cardAgeSeconds: Double?) -> MainCheckoutCardHandled? {
        let took = laterResults.contains { r in
            r.root == notice.root && r.status == "done"
                && (r.kind == .rescue || ((r.kind == .move || r.kind == .discard) && (r.fileCount ?? 0) >= notice.files.count))
        }
        if took { return .result }
        guard let cardAgeSeconds, cardAgeSeconds >= MainCheckoutCopy.cardHealthLagSeconds else { return nil }
        guard root == notice.root, let fileCount else { return nil }
        if fileCount == 0 { return .gone }
        guard let listed, truncated != true, listed.count >= fileCount else { return nil }
        let now = Set(listed)
        return notice.files.contains { now.contains($0.path) } ? nil : .gone
    }

    public static func handled(_ notice: MainCheckoutChangedNotice, laterResults: [MainCheckoutActionResult],
                               health: RunnerRepoHealth?, cardAgeSeconds: Double?) -> MainCheckoutCardHandled? {
        handled(notice, laterResults: laterResults, root: health?.root, fileCount: health?.fileCount,
                truncated: health?.truncated, listed: health?.paths, cardAgeSeconds: cardAgeSeconds)
    }

    /// The card `item` of `items`, against the result lines after it, at `now`.
    public static func handled(_ notice: MainCheckoutChangedNotice, item: MainCheckoutNoticeItem, in items: [TranscriptItem],
                               health: RunnerRepoHealth?, now: Date = Date()) -> MainCheckoutCardHandled? {
        let later = items.compactMap { other -> MainCheckoutActionResult? in
            guard case .mainCheckout(let m) = other, m.seq > item.seq else { return nil }
            return m.result
        }
        let age = item.ts.flatMap(RelativeTime.parse).map { now.timeIntervalSince($0) }
        return handled(notice, laterResults: later, health: health, cardAgeSeconds: age)
    }
}

/// Why a main checkout card no longer offers its actions.
public enum MainCheckoutCardHandled: String, Equatable, Sendable {
    /// A result line after it took its files.
    case result
    /// The checkout no longer holds any of them.
    case gone

    public var line: String { line(OrbitL10n(.en)) }

    public func line(_ l10n: OrbitL10n) -> String {
        switch self {
        case .result: return MainCheckoutCopy.Words(l10n).cardHandledResult
        case .gone: return MainCheckoutCopy.Words(l10n).cardHandledGone
        }
    }
}

/// The review sheet's file selection (board 02): every file chosen when it opens.
public struct MainCheckoutSelection: Equatable, Sendable {
    public private(set) var chosen: Set<String>
    public let all: [String]
    private let files: [MainCheckoutFile]

    public init(files: [MainCheckoutFile]) {
        self.files = files
        all = files.map(\.path)
        chosen = Set(all)
    }

    public mutating func toggle(_ path: String) {
        if chosen.contains(path) { chosen.remove(path) } else { chosen.insert(path) }
    }

    /// The chosen paths in the snapshot's order (what the request sends).
    public var paths: [String] { all.filter(chosen.contains) }

    /// Commit, Move and Discard need a file. Commit asks for no message: it is sent with `defaultMessage`.
    public var canCommit: Bool { !chosen.isEmpty }

    public var canMove: Bool { !chosen.isEmpty }

    /// The message a commit is sent with: named after the chosen files.
    public var defaultMessage: String { MainCheckoutCopy.defaultCommitMessage(files.filter { chosen.contains($0.path) }) }
}

/// Board 04: what turning worktree isolation on or off asks first, if anything. The switch itself
/// never touches the checkout and is never blocked; the dialog only says what follows.
public enum WorktreeIsolationDialog: Equatable, Sendable {
    /// On, with uncommitted files: New sessions won't see them. Review files / Cancel / Turn on.
    case turnOnDirty(body: String)
    /// On, with the checkout stuck mid-operation: Clean up checkout / Cancel / Turn on.
    case turnOnStuck(body: String)
    /// On or off, with nothing reported: Orbit can't see the checkout.
    case unseen(turningOn: Bool)
    /// Off, with sessions still on worktrees: they keep them.
    case turnOff(body: String)

    /// The dialog's fixed words in one UI language (web `worktreeIsolationDialogCopy(t)`).
    public struct Words: Sendable {
        let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var turnOnTitle: String { l10n.t(OrbitL10n.Projects.worktreeIsolationOnTitle) }
        public var turnOffTitle: String { l10n.t(OrbitL10n.Projects.worktreeIsolationOffTitle) }
        public var unchanged: String { l10n.t(OrbitL10n.Projects.worktreeIsolationUnchanged) }
        public var unseenBody: String { l10n.t(OrbitL10n.Projects.worktreeIsolationUnseen) }
        public var reviewFiles: String { l10n.t(OrbitL10n.Projects.worktreeIsolationReviewFiles) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var turnOn: String { l10n.t(OrbitL10n.Projects.worktreeIsolationTurnOn) }
        public var turnOff: String { l10n.t(OrbitL10n.Projects.worktreeIsolationTurnOff) }
        public var cleanUpCheckout: String { l10n.t(OrbitL10n.Projects.checkoutCleanUp) }
        /// The switch's own row.
        public var switchLabel: String { l10n.t(OrbitL10n.Projects.worktreeIsolationSwitch) }
        public var switchDetail: String { l10n.t(OrbitL10n.Projects.worktreeIsolationSwitchDetail) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static let turnOnTitle = en.turnOnTitle
    public static let turnOffTitle = en.turnOffTitle
    public static let unchanged = en.unchanged
    public static let unseenBody = en.unseenBody
    public static let reviewFiles = en.reviewFiles
    public static let cancel = en.cancel
    public static let turnOn = en.turnOn
    public static let turnOff = en.turnOff
    public static let cleanUpCheckout = en.cleanUpCheckout
    /// The switch's own row, in web's words.
    public static let switchLabel = en.switchLabel
    public static let switchDetail = en.switchDetail

    public var title: String { title(OrbitL10n(.en)) }

    public func title(_ l10n: OrbitL10n) -> String {
        let words = Words(l10n)
        switch self {
        case .turnOnDirty, .turnOnStuck: return words.turnOnTitle
        case .unseen(let on): return on ? words.turnOnTitle : words.turnOffTitle
        case .turnOff: return words.turnOffTitle
        }
    }

    /// The paragraphs under the title. The bodies were worded when the dialog was made (`make`'s `l10n`).
    public var message: String { message(OrbitL10n(.en)) }

    public func message(_ l10n: OrbitL10n) -> String {
        let words = Words(l10n)
        switch self {
        case .turnOnDirty(let body), .turnOnStuck(let body): return body + "\n\n" + words.unchanged
        case .unseen: return words.unseenBody
        case .turnOff(let body): return body
        }
    }

    public var confirm: String { confirm(OrbitL10n(.en)) }

    public func confirm(_ l10n: OrbitL10n) -> String {
        let words = Words(l10n)
        switch self {
        case .turnOnDirty, .turnOnStuck: return words.turnOn
        case .unseen(let on): return on ? words.turnOn : words.turnOff
        case .turnOff: return words.turnOff
        }
    }

    public static func dirtyBody(root: String, fileCount: Int, branch: String, head: String,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.worktreeIsolationDirty,
               ["root": .text(root), "count": .number(fileCount), "branch": .text(branch),
                "sha": .text(MainCheckoutCopy.shortSha(head))])
    }

    public static func stuckBody(root: String, state: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        state == "unmerged"
            ? l10n.t(OrbitL10n.Projects.worktreeIsolationConflicts, ["root": .text(root)])
            : l10n.t(OrbitL10n.Projects.worktreeIsolationStuck, ["root": .text(root), "operation": .text(state)])
    }

    public static func offBody(root: String, unmergedSessions: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.worktreeIsolationOffBody, ["root": .text(root), "count": .number(unmergedSessions)])
    }

    /// Board 04's rules. Nil: switch at once, as today (a clean checkout, or turning off with no
    /// session on a worktree).
    /// - `health`: the workspace's heartbeat report; nil when its runner is offline or reported none.
    /// - `unmergedSessions`: sessions of this workspace still on a worktree.
    public static func make(turningOn: Bool, health: RunnerRepoHealth?, workDir: String?,
                            unmergedSessions: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> WorktreeIsolationDialog? {
        guard let health, let state = health.state else {
            // Turning off with no worktree session left says nothing either way.
            if !turningOn && unmergedSessions == 0 { return nil }
            return .unseen(turningOn: turningOn)
        }
        let root = health.root.flatMap { $0.isEmpty ? nil : $0 } ?? workDir ?? ""
        if turningOn {
            if ["unmerged", "merge", "rebase", "cherry-pick", "revert"].contains(state) {
                return .turnOnStuck(body: stuckBody(root: root, state: state, l10n: l10n))
            }
            let files = health.fileCount ?? (state == "dirty" ? health.paths?.count ?? 0 : 0)
            guard files > 0 else { return nil }
            return .turnOnDirty(body: dirtyBody(root: root, fileCount: files, branch: health.branch ?? "HEAD",
                                                head: health.head ?? "", l10n: l10n))
        }
        return unmergedSessions > 0 ? .turnOff(body: offBody(root: root, unmergedSessions: unmergedSessions, l10n: l10n)) : nil
    }
}

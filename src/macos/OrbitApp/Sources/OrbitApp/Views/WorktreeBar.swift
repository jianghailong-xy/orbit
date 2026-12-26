import SwiftUI
import OrbitKit

/// Worktree status bar shown directly above the composer, mirroring web's `SessionOutputs`: the
/// branch this session's work lives on (with the `orbit/…-hash` parts dimmed) + its colored `+/−`
/// diff summary, collapsed to one line and expandable to the changed-file list. A git-state-driven
/// primary action — Commit while the worktree is dirty, Merge once it's clean — sits on the right,
/// reflecting the runner's async outcome (Merging…/✓ Merged/✓ In main/Resolve/Retry). For a session
/// that edits its workspace's folder directly (no worktree) it becomes an amber notice that says why,
/// offers Initialize git… and closes. Hidden entirely when there's nothing to show. All the decisions
/// live in `WorktreeBarLogic`; this view just renders them.
/// Extracted from `WorktreeBar.sessionBar` so the shared-folder notice and confirmation dialog are
/// a standalone leaf view type rather than inflating `WorktreeBar`'s SwiftUI generic metadata.
private struct WorktreeSharedFolderNudgeView: View {
    @Environment(AppModel.self) private var app
    let console: ConsoleModel
    @Binding var noticeHiddenFor: String?
    @State private var confirmingInitGit = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        let workspaceID = console.worktree.detail?.workspace?.id
        let workspace = workspaceID.flatMap { app.agents?.agent($0) }
        if noticeHiddenFor != console.sessionID,
           let notice = WorktreeBarLogic.sharedFolderNotice(workDirIsGit: workspace?.workDirIsGit,
                                                            enableWorktree: workspace?.enableWorktree,
                                                            autoInitGit: workspace?.autoInitGit) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    noticeHeadline(notice.headline(workDir: workspace?.workDir, l10n: l10n))
                        .font(.orbitLabel.weight(.semibold)).foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                        .layoutPriority(1)
                    Spacer(minLength: 4)
                    if notice == .noBranch {
                        noticeClose(notice) { noticeHiddenFor = console.sessionID }
                    } else if let workspaceID {
                        WTPillButton(title: WorktreeBarLogic.initializeGit(l10n: l10n), tint: .orange) { confirmingInitGit = true }
                            .fixedSize()
                        noticeClose(notice) { app.setWorktreeIsolation(false, inWorkspace: workspaceID) }
                    }
                }
                Text(notice.detail(l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.orange.opacity(0.4)))
            .orbitConfirmation(WorktreeBarLogic.initializeGitTitle(l10n: l10n), isPresented: $confirmingInitGit) {
                Button(WorktreeBarLogic.initializeGitConfirm(l10n: l10n)) {
                    if let workspaceID { app.initializeGit(inWorkspace: workspaceID) }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: {
                Text(WorktreeBarLogic.initializeGitMessage(workDir: workspace?.workDir,
                                                           workspaceName: workspace?.name, l10n: l10n))
            }
            .padding(.bottom, .composerBandGap)
        }
    }

    private func noticeHeadline(_ headline: (lead: String, path: String?, tail: String)) -> Text {
        guard let path = headline.path else { return Text(headline.lead + headline.tail) }
        return Text(headline.lead) + Text(path).font(.orbitMono.weight(.medium)) + Text(headline.tail)
    }

    private func noticeClose(_ notice: WorktreeBarLogic.SharedFolderNotice,
                             action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark").font(.orbitLabel)
                .padding(4).contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(.secondary)
        .accessibilityLabel(notice.closeLabel(l10n: l10n))
        .help(notice.closeHelp(l10n: l10n))
    }
}

struct WorktreeBar: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #else
    @Environment(\.openWindow) private var openWindow
    #endif
    let console: ConsoleModel
    /// The bar opens one sheet at a time — the session's diff, or the merge recovery's review — so
    /// they share one `.sheet(item:)` host rather than stacking two `.sheet`s on the container.
    private enum Sheet: Identifiable {
        case diff(commitSha: String?, startOnAllChanges: Bool)
        case recovery
        var id: String {
            switch self {
            case .diff(let sha, let all): return "diff:\(sha ?? ""):\(all)"
            case .recovery: return "recovery"
            }
        }
    }
    @State private var sheet: Sheet?
    @State private var copied = false
    #if os(macOS)
    /// Whether the inline commit list under the bar is expanded (web parity: `commitsOpen`).
    /// Reset when switching sessions so the reused macOS bar never carries one session's open list
    /// onto another.
    @State private var commitsOpen: Bool
    @State private var hoveringRow = false
    @State private var hoveringBranch = false

    init(console: ConsoleModel, initialCommitsOpen: Bool = false) {
        self.console = console
        _commitsOpen = State(initialValue: initialCommitsOpen)
    }
    #endif
    /// The session whose no-branch notice its ✕ hid (web's `noticeHiddenFor`): there is nothing to
    /// change on the workspace, so closing only hides it here. A session id, not a flag, because a Mac
    /// reuses this bar for whichever session is open.
    @State private var noticeHiddenFor: String?

    var body: some View {
        // A CONCRETE container (VStack), not `Group`, so the `.sheet` below has a stable host that's
        // always in the tree even while the bar's content is hidden (a `Group` applies its modifiers to
        // its current *child* — `EmptyView` when hidden — so the sheet would ride a transient view). The
        // status poll that fills `worktree.detail` is owned by `ConsoleModel` and driven by the app's
        // focus state (see `startStreaming`), NOT a view `.task` here, so it keeps running even when this
        // pushed detail's lifecycle churns on iPhone and freezes an on-screen `.task`.
        VStack(spacing: 0) {
            // The workspace's main checkout, for Shared and Worktree sessions alike (boards 01⑤, 02④):
            // above this session's own bar, because it is about the checkout every session shares.
            MainCheckoutBarView(console: console)
            sessionBar
        }
        // The main checkout's review, opened from this bar, the card or a result line: a window of its own on
        // the Mac, a sheet on the phone.
        #if os(macOS)
        .onChange(of: console.mainCheckout.reviewWorkspaceID, initial: true) { _, workspaceID in
            guard let workspaceID else { return }
            console.mainCheckout.reviewWorkspaceID = nil
            ReviewWindows.shared.openMainCheckout(openWindow, workspaceID: workspaceID, model: console.mainCheckout,
                                                  console: console)
        }
        #else
        .sheet(item: Binding(get: { console.mainCheckout.reviewWorkspaceID.map(ReviewTarget.init) },
                             set: { if $0 == nil { console.mainCheckout.reviewWorkspaceID = nil } })) { target in
            MainCheckoutReviewSheet(model: console.mainCheckout, workspaceID: target.id, console: console)
        }
        #endif
    }

    /// The session's diff: its own Worktree changes window on the Mac, the drill-down sheet on the phone.
    private func openDiff(commitSha: String?, allChanges: Bool) {
        #if os(macOS)
        ReviewWindows.shared.openWorktree(openWindow, sessionID: console.sessionID, commitSha: commitSha,
                                          allChanges: allChanges)
        #else
        sheet = .diff(commitSha: commitSha, startOnAllChanges: allChanges)
        #endif
    }

    private struct ReviewTarget: Identifiable { let id: String }

    /// The open sheet when it shows the way asked for: the diff on a wide iPad full screen, everything else as a sheet.
    private func presented(fullScreen: Bool) -> Binding<Sheet?> {
        #if os(iOS)
        let diffFullScreen = WorktreeChangesColumns.fillsScreen(horizontalSizeClass)
        #else
        let diffFullScreen = false
        #endif
        return Binding(
            get: {
                guard let sheet else { return nil }
                if case .diff = sheet { return diffFullScreen == fullScreen ? sheet : nil }
                return fullScreen ? nil : sheet
            },
            set: { sheet = $0 })
    }

    /// This session's own worktree: the branch, its diff and Commit / Merge, or the no-git notice.
    private var sessionBar: some View {
        VStack(spacing: 0) {
            let d = console.worktree.detail
            let files = d?.changedFiles ?? []
            switch WorktreeBarLogic.mode(isolationStatus: d?.isolationStatus, branch: d?.branch,
                                         changedFileCount: files.count,
                                         mergeStatus: d?.mergeStatus,
                                         commitStatus: d?.commitStatus,
                                         hasMergeRecovery: d?.mergeRecovery != nil,
                                         hasSourceLanding: d?.sourceLanding != nil) {
            case .hidden:
                EmptyView()
            case .notIsolated:
                nudge
            case .worktree:
                if let d, let branch = d.branch { pill(detail: d, branch: branch, files: files) }
            }
        }
        .sheet(item: presented(fullScreen: false)) { which in
            switch which {
            case .diff(let sha, let startOnAllChanges):
                DiffSheet(console: console, initialCommitSha: sha, startOnAllChanges: startOnAllChanges)
            case .recovery: MergeRecoverySheet(console: console)
            }
        }
        #if os(iOS)
        // A wide iPad shows the diff in columns, which need the whole screen (board docs/mocks/ipad-worktree-changes).
        .fullScreenCover(item: presented(fullScreen: true)) { which in
            if case .diff(let sha, let startOnAllChanges) = which {
                DiffSheet(console: console, initialCommitSha: sha, startOnAllChanges: startOnAllChanges)
            }
        }
        #endif
        #if os(macOS)
        .onChange(of: console.sessionID) { _, _ in
            commitsOpen = false
            hoveringRow = false
        }
        #endif
    }

    // MARK: - shared-nogit nudge

    /// The amber notice for a session that edits its workspace's folder directly (web's
    /// `SharedFolderNotice`), isolated in a standalone view struct so its confirmation dialog and
    /// layout tree stay out of `WorktreeBar.sessionBar`'s SwiftUI generic type metadata.
    private var nudge: some View {
        WorktreeSharedFolderNudgeView(console: console, noticeHiddenFor: $noticeHiddenFor)
    }

    // MARK: - worktree pill

    private func pill(detail d: SessionDetail, branch: String, files: [SessionChangedFile]) -> some View {
        let displayBranch = d.projectMembership?.role == .coordinator
            ? (d.projectIntegrationRef ?? branch)
            : branch
        let committed = !console.sessionStatus.isLive
        // Gate Commit/Merge on the session's AUTHORITATIVE control-plane status (what the composer's
        // Stop button reads via `showsInterrupt`), not the stream-derived `sessionStatus`: the latter
        // never reliably reaches `.running` on a cold open of an already-running session (no durable
        // "running" event is replayed), which left Commit enabled — and Merge shown — mid-turn. Fall
        // back to the reconciled stream status only until the session record loads (fresh deep link).
        // A message on its way counts before either status says so — see `WorktreeBarLogic.turnActive`.
        let session = app.session(id: console.sessionID)
        let turnActive = WorktreeBarLogic.turnActive(status: session?.effectiveRunStatus ?? console.sessionStatus,
                                                     runningSubagents: session?.runningSubagentCount,
                                                     sending: console.sending || console.awaitingReply)
        let primary = WorktreeBarLogic.primary(worktreeDirty: d.worktreeDirty,
                                                committed: committed, turnActive: turnActive)
        let add = files.reduce(0) { $0 + max(0, $1.additions) }
        let del = files.reduce(0) { $0 + max(0, $1.deletions) }
        // A failed commit gets its own panel (what happened, why, what to do); the plain failure line
        // below is for a failed merge.
        let commitFailure = WorktreeBarLogic.commitFailure(commitStatus: d.commitStatus,
                                                           commitError: d.commitError,
                                                           commitResultMessage: d.commitResultMessage,
                                                           l10n: l10n)
        let conflict = commitFailure != nil ? nil : WorktreeBarLogic.mergeConflict(mergeStatus: d.mergeStatus,
                                                                                  mergeError: d.mergeError,
                                                                                  mergeTarget: d.mergeTarget,
                                                                                  branch: branch, l10n: l10n)
        let failure = commitFailure != nil || conflict != nil ? nil
            : WorktreeBarLogic.failureMessage(mergeStatus: d.mergeStatus, mergeError: d.mergeError,
                                              commitStatus: d.commitStatus, commitError: d.commitError,
                                              l10n: l10n)
        // Work handed to the platform to land (board docs/mocks/session-landing-slot-ios): the landing
        // is the one state the card says, so the merge control gives way to it — its second row while
        // it is on its way, a chip at the end of this row once it settled.
        let landing = SessionProjectLandings.sourceSlot(d.sourceLanding, membership: d.projectMembership, l10n: l10n)
        #if os(macOS)
        let canExpandCommits = WorktreeBarLogic.canExpandCommits(commits: d.branchCommits, fileCount: files.count)
        #endif

        return VStack(spacing: 0) {
            #if os(macOS)
            HStack(spacing: 8) {
                if let commits = d.branchCommits {
                    macCommitBarRow(branch: displayBranch, commits: commits,
                                    dirty: d.worktreeDirty == true,
                                    add: add, del: del, count: files.count,
                                    canExpand: canExpandCommits)
                } else {
                    branchSummary(branch: displayBranch, add: add, del: del, count: files.count,
                                  committed: primary == .merge, commits: d.branchCommits,
                                  dirty: d.worktreeDirty == true)
                }
                // The action button keeps its size (web `flex: none`); the branch/stat truncate first
                // under narrow width.
                switch primary {
                case .commit: WorktreeCommitControl(console: console, detail: d, turnActive: turnActive).layoutPriority(2)
                case .merge:
                    if let landing {
                        if !landing.isRow { landingChip(landing) }
                    } else {
                        WorktreeMergeControl(console: console, detail: d, branch: branch).id(d.id).layoutPriority(2)
                    }
                case .none:   EmptyView()
                }
                if canExpandCommits {
                    Button { toggleCommits() } label: {
                        Image(systemName: commitsOpen ? "chevron.down" : "chevron.right")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 14, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(l10n.t(commitsOpen ? OrbitL10n.Projects.branchHideCommits : OrbitL10n.Projects.branchShowCommits))
                    .accessibilityLabel(l10n.t(commitsOpen ? OrbitL10n.Projects.branchHideCommits : OrbitL10n.Projects.branchShowCommits))
                }
            }
            // Pin to the same 30pt collapsed-row height as the background tray below (web parity: both
            // bars share `min-height: 30`) so the stack above the composer reads as one system — this 24
            // plus the bar's 3pt insets. On the row, as web has it (`.wt-row`), not the whole bar: a
            // `minHeight` frame takes any shorter height it's offered, so on the bar it let whatever the
            // bar holds under the row spill out of it — over the transcript and under the composer.
            .frame(minHeight: 24)
            .padding(.horizontal, 10).padding(.vertical, 3)
            .background(hoveringRow && (canExpandCommits || files.count > 0) ? OrbitTokens.Palette.bgHover : .clear)
            .onHover { hoveringRow = $0 }
            if let commitFailure {
                WorktreeCommitFailureView(console: console, failure: commitFailure, branch: branch)
                    .id(d.commitError ?? "")
                    .padding(.horizontal, 10).padding(.top, 2).padding(.bottom, 6)
            }
            if commitsOpen, let commits = d.branchCommits, canExpandCommits {
                WorktreeCommitListPanel(
                    commits: commits,
                    dirty: d.worktreeDirty == true,
                    fileCount: files.count,
                    baseLabel: WorktreeBarLogic.basedOn(mergeTarget: d.mergeTarget, baseSha: d.baseSha),
                    onOpenCommit: { sha in openDiff(commitSha: sha, allChanges: false) },
                    onOpenAll: { openDiff(commitSha: nil, allChanges: true) }
                )
            }
            #else
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    // The whole branch + stat summary is the tap target that opens the diff — there's no
                    // separate chevron anymore (a lone › sitting right next to the merge caret's ⌄ read as a
                    // second dropdown, not "view diff"). Copy is the secondary action, so it moves to the
                    // long-press (right-click on macOS) context menu — a plain tap can no longer silently
                    // copy, and the Commit/Merge control stays its own target so a diff tap can't fire it.
                    branchSummary(branch: displayBranch, add: add, del: del, count: files.count,
                                  committed: primary == .merge, commits: d.branchCommits,
                                  dirty: d.worktreeDirty == true)
                    // The action button keeps its size (web `flex: none`); the branch/stat truncate first
                    // under narrow width.
                    switch primary {
                    case .commit: WorktreeCommitControl(console: console, detail: d, turnActive: turnActive).layoutPriority(2)
                    case .merge:
                        if let landing {
                            if !landing.isRow { landingChip(landing) }
                        } else {
                            WorktreeMergeControl(console: console, detail: d, branch: branch).id(d.id).layoutPriority(2)
                        }
                    case .none:   EmptyView()
                    }
                }
                // Pin to the same 30pt collapsed-row height as the background tray below (web parity: both
                // bars share `min-height: 30`) so the stack above the composer reads as one system — this 24
                // plus the bar's 3pt insets. On the row, as web has it (`.wt-row`), not the whole bar: a
                // `minHeight` frame takes any shorter height it's offered, so on the bar it let whatever the
                // bar holds under the row spill out of it — over the transcript and under the composer.
                .frame(minHeight: 24)
                if let commitFailure {
                    WorktreeCommitFailureView(console: console, failure: commitFailure, branch: branch)
                        .id(d.commitError ?? "")
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 3)
            #endif
            // A failed merge is its own section under the row, inset from the bar's edges rather than
            // sitting on its bottom border (web `.wt-merge-inset`, board docs/mocks/merge-conflict-strip).
            if d.mergeRecovery == nil, conflict != nil || failure != nil {
                Divider()
                HStack(alignment: .top, spacing: 8) {
                    Group {
                        if let conflict {
                            WorktreeMergeConflictView(conflict: conflict).id(d.mergeError ?? "")
                        } else if let failure {
                            failureView(message: failure)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // Closes it everywhere (web `.wt-merge-dismiss`, board docs/mocks/merge-error-dismiss).
                    Button { Task { await console.worktree.dismissMergeFailure() } } label: {
                        Image(systemName: "xmark").font(.orbitLabel)
                            .padding(4).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(.secondary)
                    .disabled(console.worktree.busy)
                    .accessibilityLabel(l10n.t(OrbitL10n.Common.dismiss))
                    .help(l10n.t(OrbitL10n.Common.dismiss))
                    .padding(.top, -4)
                }
                .padding(.leading, 10).padding(.trailing, 6).padding(.top, 9).padding(.bottom, 10)
            }
            // A merge held for target recovery is the bar's second row: what holds it, one line, and
            // the review behind it in a sheet — never the review itself, which is taller than the band
            // can give on a phone. The row is the recovery's only way in; the merge slot above gives
            // way to it.
            if commitFailure == nil, let recovery = d.mergeRecovery {
                Divider()
                MergeRecoveryRow(recovery: recovery, working: d.mergeStatus == "pending") { sheet = .recovery }
            } else if let landing, landing.isRow {
                sourceLandingStatusRow(landing)
                    .padding(.horizontal, 6).padding(.bottom, 6).padding(.top, 2)
            }
        }
        // The same subtle tint the tray uses, NOT `.bar`: the two are peers in the stack and have to
        // read as one surface (web parity: `.wt-bar` and `.bg-tray` are both `--bg-subtle`). This
        // fill is also what lets the pill stand on the bare content backdrop now that `ComposerBand`
        // carries no surface of its own.
        .composerBandCard()
        .padding(.bottom, .composerBandGap)
    }

    /// A settled landing status at the end of the branch row, read-only.
    private func landingChip(_ slot: SourceLandingSlot) -> some View {
        Text(slot.text)
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(slot.kind == .landed ? Color.green : Color.secondary)
            .lineLimit(1)
            .layoutPriority(2)
    }

    /// An open landing status as the worktree card's second row, read-only.
    private func sourceLandingStatusRow(_ slot: SourceLandingSlot) -> some View {
        let ink: Color = switch slot.kind {
        case .running: .accentColor
        case .stopped: .orange
        default: .primary
        }
        let fill: Color = switch slot.kind {
        case .running: Color.accentColor.opacity(0.1)
        case .stopped: Color.orange.opacity(0.12)
        default: Color.primary.opacity(0.05)
        }
        return HStack(spacing: 6) {
            Group {
                switch slot.kind {
                case .running: ProgressView().controlSize(.small)
                case .stopped: Image(systemName: "exclamationmark.triangle")
                default: Image(systemName: "clock")
                }
            }
            .font(.orbitMeta.weight(.semibold))
            .frame(width: 16)
            Text(slot.text)
                .font(.orbitLabel.weight(.semibold))
                .lineLimit(1)
                .layoutPriority(1)
            if let into = slot.into {
                Text("· \(into)")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 4)
        }
        .foregroundStyle(ink)
        .padding(.horizontal, 10)
        .frame(minHeight: 30)
        .background(fill, in: RoundedRectangle(cornerRadius: 8))
    }

    #if os(macOS)
    /// The macOS commits-mode row, mirroring web's `SessionOutputs` + `CommitSummary`: the branch
    /// pill copies on click, while the commit summary, spacer and right-aligned `+/−` toggle the
    /// inline commit list instead of jumping straight into the review sheet.
    @ViewBuilder
    private func macCommitBarRow(branch: String, commits: [BranchCommit], dirty: Bool,
                                 add: Int, del: Int, count: Int, canExpand: Bool) -> some View {
        Button { copyBranch(branch) } label: {
            branchLabel(branch, hovering: hoveringBranch)
        }
        .buttonStyle(.plain)
        .onHover { hoveringBranch = $0 }
        .help(l10n.t(OrbitL10n.Sessions.consoleCopyBranch))
        .contextMenu { copyBranchButton(branch) }
        .layoutPriority(1)

        if canExpand {
            Button { toggleCommits() } label: {
                macCommitSummaryAndStat(commits: commits, dirty: dirty, add: add, del: del, fileCount: count)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .layoutPriority(1)
            .accessibilityLabel(l10n.t(commitsOpen ? OrbitL10n.Projects.branchHideCommits : OrbitL10n.Projects.branchShowCommits))
            .accessibilityHint(l10n.t(commitsOpen ? OrbitL10n.Projects.branchCollapsesList : OrbitL10n.Projects.branchExpandsList))
            .help(l10n.t(commitsOpen ? OrbitL10n.Projects.branchHideCommits : OrbitL10n.Projects.branchShowCommits))
        } else {
            macCommitSummaryAndStat(commits: commits, dirty: dirty, add: add, del: del, fileCount: count)
                .layoutPriority(1)
        }
    }

    private func macCommitSummaryAndStat(commits: [BranchCommit], dirty: Bool,
                                         add: Int, del: Int, fileCount: Int) -> some View {
        HStack(spacing: 6) {
            if commits.isEmpty {
                (Text(l10n.t(OrbitL10n.Projects.branchUncommitted)).fontWeight(.semibold)
                    + Text(" · " + WorktreeBarLogic.fileCountLabel(fileCount, l10n: l10n)).foregroundStyle(.secondary))
                    .font(.orbitLabel)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            } else {
                let latest = commits[0]
                let subject = WorktreeBarLogic.subject(latest, l10n: l10n)
                if commits.count > 1 {
                    Text(WorktreeBarLogic.commitCountLabel(commits.count, l10n: l10n))
                        .font(.orbitLabel.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(1)
                }
                if dirty {
                    Text(l10n.t(OrbitL10n.Projects.branchPlusUncommitted))
                        .font(.orbitBadge)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Color.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(1)
                }
                (commits.count > 1
                    ? Text(l10n.t(OrbitL10n.Projects.branchLatest)).foregroundStyle(.secondary) + Text(subject)
                    : Text(subject))
                    .font(.orbitLabel)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .help(subject)
            }
            Spacer(minLength: 4)
            (Text("+\(add)").foregroundStyle(.green) + Text(" −\(del)").foregroundStyle(.red))
                .font(.orbitMono)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .layoutPriority(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func toggleCommits() {
        let next = !commitsOpen
        withAnimation(.easeOut(duration: 0.12)) {
            commitsOpen = next
        }
        if next {
            Task { await console.worktree.refreshBranchForCommitList() }
        }
    }
    #endif

    @ViewBuilder
    private func branchSummary(branch: String, add: Int, del: Int, count: Int, committed: Bool,
                               commits: [BranchCommit]? = nil, dirty: Bool = false) -> some View {
        if count == 0 {
            HStack(spacing: 8) {
                branchLabel(branch)
                summaryStat(add: add, del: del, count: count, committed: committed, commits: commits, dirty: dirty)
                Spacer(minLength: 4)
            }
            .layoutPriority(1)
            .contextMenu { copyBranchButton(branch) }
        } else {
            Button { openDiff(commitSha: nil, allChanges: false) } label: {
                HStack(spacing: 8) {
                    branchLabel(branch)
                    summaryStat(add: add, del: del, count: count, committed: committed, commits: commits, dirty: dirty)
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .layoutPriority(1)
            .contextMenu { copyBranchButton(branch) }
            .accessibilityHint(l10n.t(OrbitL10n.Projects.worktreeOpensDiff))
            .help(l10n.t(OrbitL10n.Projects.landingCardViewDiff))
        }
    }

    /// The branch pill — on iOS a plain label (tap opens the diff, long-press copies); on macOS a
    /// copy button matching web's `.wt-branch`. On copy its leading glyph flashes to a green
    /// checkmark for ~1.5s so the clipboard write is immediately visible.
    private func branchLabel(_ branch: String, hovering: Bool = false) -> some View {
        HStack(spacing: 4) {
            Image(systemName: copied ? "checkmark" : "arrow.triangle.branch")
                .font(.orbitMeta).foregroundStyle(copied ? Color.green : Color.secondary)
            BranchLabelView(branch: branch).lineLimit(1).truncationMode(.middle)
        }
        .padding(.horizontal, 6).padding(.vertical, 2)
        #if os(macOS)
        .background(hovering ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgRaised,
                    in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(OrbitTokens.Palette.border))
        #else
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Color.primary.opacity(0.1)))
        #endif
    }

    private func copyBranchButton(_ branch: String) -> some View {
        Button { copyBranch(branch) } label: {
            Label(l10n.t(OrbitL10n.Sessions.consoleCopyBranch), systemImage: "doc.on.doc")
        }
    }

    private func copyBranch(_ branch: String) {
        PlatformPasteboard.copyString(branch)
        PlatformHaptics.success()
        copied = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            copied = false
        }
    }

    /// The bar counted in commits when the runner reports them (board session-commits-first/02-native A),
    /// else today's file count.
    @ViewBuilder
    private func summaryStat(add: Int, del: Int, count: Int, committed: Bool, commits: [BranchCommit]?, dirty: Bool) -> some View {
        if let commits {
            commitsStatView(commits: commits, dirty: dirty, add: add, del: del, fileCount: count)
        } else {
            statView(add: add, del: del, count: count, committed: committed)
        }
    }

    /// "3 commits + uncommitted  +479 −54", or "Uncommitted · 8 files" before the first commit. Short of
    /// room it drops the line counts, then the "+ uncommitted" tag, never the count. The newest subject
    /// leads on a wide bar (iPad, Mac), as on the web; a phone row has no room for it, and the sheet
    /// opens on the commit list instead.
    private func commitsStatView(commits: [BranchCommit], dirty: Bool, add: Int, del: Int, fileCount: Int) -> some View {
        let lines = (Text("+\(add)").foregroundStyle(.green) + Text(" −\(del)").foregroundStyle(.red)).font(.orbitMono)
        let label = commits.isEmpty
            ? Text(l10n.t(OrbitL10n.Projects.branchUncommitted)).fontWeight(.semibold)
                + Text(" · " + WorktreeBarLogic.fileCountLabel(fileCount, l10n: l10n)).foregroundStyle(.secondary)
            : Text(WorktreeBarLogic.commitCountLabel(commits.count, l10n: l10n)).fontWeight(.semibold)
        let pending = dirty && !commits.isEmpty
            ? Text(" " + l10n.t(OrbitL10n.Projects.branchPlusUncommitted)).foregroundStyle(.orange) : Text("")
        let latest = commits.first.map { Text(" · ").foregroundStyle(.secondary) + Text($0.subject) } ?? Text("")
        return ViewThatFits(in: .horizontal) {
            if showsLatestSubject {
                (label + pending + latest + Text("  ") + lines).fixedSize()
            }
            (label + pending + Text("  ") + lines).fixedSize()
            (label + pending).fixedSize()
            label.fixedSize()
        }
        .font(.orbitLabel)
        .lineLimit(1)
        .layoutPriority(1)
    }

    /// Whether the bar may lead with the newest commit's subject: not on a phone (board decision B).
    private var showsLatestSubject: Bool {
        #if os(iOS)
        horizontalSizeClass == .regular
        #else
        true
        #endif
    }

    /// The count is the row's reading: it takes its room before the branch name, which gives way
    /// first. Short of room it drops words rather than truncating — "· committed" (the Merge button
    /// beside it says as much), then the file count — so the Merge button keeps its title on a phone.
    private func statView(add: Int, del: Int, count: Int, committed: Bool) -> some View {
        let lines = Text("+\(add)").foregroundStyle(.green) + Text(" −\(del)").foregroundStyle(.red)
        let files = lines + Text(" " + l10n.t(OrbitL10n.Sessions.consoleWorktreeFiles, ["count": .number(count)]))
            .foregroundStyle(.secondary)
        return ViewThatFits(in: .horizontal) {
            if committed {
                (lines + Text(" " + l10n.t(OrbitL10n.Sessions.consoleWorktreeFilesCommitted, ["count": .number(count)]))
                    .foregroundStyle(.secondary)).fixedSize()
            }
            files.fixedSize()
            lines.fixedSize()
        }
        .font(.orbitMono)
        .lineLimit(1)
        .layoutPriority(1)
    }

    private func failureView(message: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(Color.red)
                .padding(.top, 1)
            Text(message)
                .font(.orbitMeta)
                .foregroundStyle(Color.red)
                .lineLimit(6)
                .truncationMode(.tail)
                .textSelection(.enabled)
        }
        .contextMenu {
            Button { copyFailureText(message) } label: {
                Label(l10n.t(OrbitL10n.Projects.worktreeCopyFailureReason), systemImage: "doc.on.doc")
            }
        }
        .accessibilityLabel(message)
    }

    private func copyFailureText(_ text: String) {
        PlatformPasteboard.copyString(text)
        PlatformHaptics.success()
    }

}

#if os(macOS)
/// The expanded commit list under the macOS worktree bar, mirroring web's `CommitList`
/// (`SessionCommits.tsx`): optional uncommitted row, commits newest first, and the whole-branch
/// footer ("All changes · N files   based on main @ sha"). Standalone leaf view so its hover
/// and scroll state stay out of `WorktreeBar`'s SwiftUI generic metadata.
private struct WorktreeCommitListPanel: View {
    let commits: [BranchCommit]
    let dirty: Bool
    let fileCount: Int
    let baseLabel: String?
    let onOpenCommit: (String) -> Void
    let onOpenAll: () -> Void
    @State private var hoveringAllChanges = false
    @Environment(\.l10n) private var l10n
    /// The rows' own height, measured: the list is as tall as its rows up to `listCap`, then scrolls.
    @State private var rowsHeight: CGFloat = 0

    /// Leaves room for the footer (~32pt) so the whole panel matches web's 260px cap.
    private static let listCap: CGFloat = 224

    var body: some View {
        let showPending = WorktreeBarLogic.shouldShowPendingRow(commits: commits, worktreeDirty: dirty)
        let rowCount = commits.count + (showPending ? 1 : 0)
        let rows = VStack(spacing: 0) {
            if showPending {
                WorktreeInlinePendingRow(action: onOpenAll)
            }
            ForEach(commits) { commit in
                WorktreeInlineCommitRow(commit: commit) { onOpenCommit(commit.sha) }
            }
        }
        .padding(.vertical, 4)

        VStack(spacing: 0) {
            Divider().opacity(0.5)
            if rowCount > 0 {
                // A fixed height, not `maxHeight`: a flexible frame takes all the height the composer band
                // offers, which left one commit's list 224pt tall with the space empty under its row.
                ScrollView {
                    rows.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(rowsHeight, Self.listCap))
            }
            Divider().opacity(0.5)
            HStack(spacing: 6) {
                Button(action: onOpenAll) {
                    Text(l10n.t(OrbitL10n.Projects.branchAllChanges))
                        .font(.orbitLabel)
                        .foregroundStyle(Color.accentColor)
                        .underline(hoveringAllChanges)
                }
                .buttonStyle(.plain)
                .onHover { hoveringAllChanges = $0 }
                Text("· " + WorktreeBarLogic.fileCountLabel(fileCount, l10n: l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if let baseLabel {
                    Text(l10n.t(OrbitL10n.Projects.branchBasedOn, ["base": .text(baseLabel)]))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .background(OrbitTokens.Palette.bgRaised)
    }
}

/// One commit row inside the expanded macOS worktree bar (web parity: `CommitRow`).
private struct WorktreeInlineCommitRow: View {
    let commit: BranchCommit
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        let saved = WorktreeBarLogic.savedByLabel(commit.savedBy, l10n: l10n)
        let stat = WorktreeBarLogic.commitStat(commit)
        Button(action: action) {
            HStack(spacing: 10) {
                Circle()
                    .strokeBorder(saved == nil ? Color.clear : Color.secondary.opacity(0.6), lineWidth: 1.5)
                    .background(Circle().fill(saved == nil ? Color.secondary : Color.clear))
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 2) {
                    Text(WorktreeBarLogic.subject(commit, l10n: l10n))
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    HStack(spacing: 5) {
                        Text(WorktreeBarLogic.shortSha(commit.sha))
                            .font(.orbitMonoFine)
                            .layoutPriority(1)
                        Text(meta)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if let saved {
                            Text(saved)
                                .font(.orbitBadge)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(OrbitTokens.Palette.bgHover, in: RoundedRectangle(cornerRadius: 4))
                                .layoutPriority(1)
                                .help(WorktreeBarLogic.savedByTitle(commit.savedBy, l10n: l10n) ?? saved)
                        }
                    }
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                (Text("+\(stat.add)").foregroundStyle(.green) + Text(" −\(stat.del)").foregroundStyle(.red))
                    .font(.orbitMonoFine)
                    .fixedSize()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(hovering ? OrbitTokens.Palette.bgHover : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(WorktreeBarLogic.commitRowTooltip(commit, l10n: l10n))
    }

    private var meta: String {
        let files = WorktreeBarLogic.fileCountLabel(commit.files.count, atLeast: commit.filesTruncated == true, l10n: l10n)
        if let ago = RelativeTime.ago(commit.committedAt) { return "· \(ago) · \(files)" }
        return "· \(files)"
    }
}

/// The leading "Uncommitted changes" row inside the expanded macOS worktree bar (web parity: `PendingRow`).
private struct WorktreeInlinePendingRow: View {
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Circle()
                    .strokeBorder(Color.orange, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 2) {
                    Text(l10n.t(OrbitL10n.Projects.branchPendingTitle))
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(l10n.t(OrbitL10n.Projects.branchPendingMeta))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(hovering ? OrbitTokens.Palette.bgHover : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(l10n.t(OrbitL10n.Projects.branchPendingTip))
    }
}
#endif

/// Render an auto-generated `orbit/<slug>-<hash>` branch with the prefix + hash dimmed so the
/// meaningful slug reads first; falls back to the raw name for any other shape. Mirrors web `BranchLabel`.
struct BranchLabelView: View {
    let branch: String
    var body: some View {
        if let p = WorktreeBarLogic.branchParts(branch) {
            (Text(p.prefix).foregroundStyle(.secondary)
                + Text(p.slug)
                + Text(p.hash).foregroundStyle(.secondary))
                .font(.orbitMono)
        } else {
            Text(branch).font(.orbitMono)
        }
    }
}

// MARK: - primary actions

/// Status-aware "Merge to main" control (mirrors web `MergeButton`): idle → a Merge button with an
/// optional target-branch menu; pending → "Merging…"; merged → a ✓ chip; already-in-main → "✓ In
/// main"; pull_request → the pull request's state, opening it; conflict → "Resolve in session";
/// error → "Retry merge".
private struct WorktreeMergeControl: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let detail: SessionDetail
    let branch: String
    /// The branch the user picked via the caret — it only re-points the primary button's target; the
    /// merge itself waits for a tap on the primary button. It may name a branch that doesn't exist yet.
    @State private var selectedTarget: String? = nil

    var body: some View {
        let status = detail.mergeStatus
        let targets = detail.mergeTargets ?? []
        let busy = console.worktree.busy
        let defaultTarget = detail.mergeTarget ?? WorktreeBarLogic.defaultTarget(
            targets: targets, agentDefaultTarget: detail.agent?.defaultMergeTarget)
        // The user's caret pick re-points the primary button until they merge.
        let picked = selectedTarget
        // Branch divergence: the agent ran `git checkout -b` inside the worktree, so its real HEAD
        // (worktreeBranch) is no longer the branch Orbit tracks. Merge / "✓ In main" would act on the
        // wrong (tracked) branch, so we surface the untracked branch + an Adopt action instead.
        let diverged = (detail.worktreeBranch.map { !$0.isEmpty && $0 != branch }) ?? false

        if diverged, let wb = detail.worktreeBranch {
            adoptControl(worktreeBranch: wb, busy: busy)
        } else if detail.mergeRecovery != nil, detail.mergeRecoverySupported == true {
            // The recovery's steps live in its review sheet, opened from the bar's second row — a
            // button here would be a second way into the same thing.
            EmptyView()
        } else if status == "merged" {
            let elsewhere = detail.mergeTarget != nil && detail.mergeTarget != "main" && detail.mergeTarget != "master"
            WTChip(title: elsewhere
                   ? l10n.t(OrbitL10n.Sessions.consoleMergedArrow, ["target": .text(detail.mergeTarget!)])
                   : l10n.t(OrbitL10n.Sessions.consoleMerged))
        } else if detail.branchMerged == true && status == nil {
            let landed = detail.mergeTarget
                ?? (targets.contains("main") ? "main" : targets.contains("master") ? "master" : "main")
            WTChip(title: l10n.t(OrbitL10n.Sessions.consoleMergeIn, ["target": .text(landed)]))
        } else if status == "pull_request" {
            let line = WorktreeBarLogic.mergePullRequestLine(detail.mergePullRequest, target: detail.mergeTarget ?? defaultTarget ?? "main",
                                                             l10n: l10n)
            if let url = line.url.flatMap(URL.init(string:)) {
                Button { openURL(url) } label: { WTChip(title: line.label + " ↗", color: pullRequestInk(line.tone)) }
                    .buttonStyle(.plain)
                    .help(line.detail)
            } else {
                WTChip(title: line.label, color: pullRequestInk(line.tone)).help(line.detail)
            }
        } else if status == "pending" {
            WTPillButton(title: l10n.t(OrbitL10n.Sessions.transcriptBandMerging), disabled: true) {}
        } else if status == "conflict" || status == "error" {
            if WorktreeBarLogic.resolvable(mergeStatus: status) {
                let onto = WorktreeBarLogic.conflictTarget(
                    mergeTarget: detail.mergeTarget, targets: targets,
                    agentDefaultTarget: detail.agent?.defaultMergeTarget)
                WTPillButton(title: l10n.t(busy ? OrbitL10n.Sessions.consoleMergeResuming : OrbitL10n.Common.resolveInSession),
                             tint: .red, disabled: busy) {
                    Task { await console.worktree.resolveInSession(branch: branch, target: onto) }
                }
            } else {
                let target = picked ?? detail.mergeTarget ?? defaultTarget
                mergeSplit(title: l10n.t(OrbitL10n.Sessions.consoleRetryMergeTo, ["target": .text(targetName(target))]),
                           tint: .red, busy: busy, primaryTarget: target,
                           targets: targets, currentTarget: target)
            }
        } else {
            let target = picked ?? defaultTarget
            mergeSplit(title: l10n.t(OrbitL10n.Projects.worktreeMergeTo, ["target": .text(targetName(target))]),
                       tint: .accentColor, busy: busy, primaryTarget: target,
                       targets: targets, currentTarget: target)
        }
    }

    /// The pull request's tone, in `LandingPullRequestBlock`'s inks.
    private func pullRequestInk(_ tone: LandingPullRequestCard.Tone) -> Color {
        switch tone {
        case .blue: return .accentColor
        case .green: return .green
        case .red: return .red
        case .amber: return ProjectPalette.warningInk
        }
    }

    /// The target as the button says it: the project's title for the project's own line, never
    /// `project/<id>`; the caret's list still names every branch in full.
    private func targetName(_ target: String?) -> String {
        SessionProjectLandings.targetName(target ?? "main", membership: detail.projectMembership)
    }

    /// Divergence flag + Adopt action, shown in the merge slot when the worktree's real HEAD has
    /// left the tracked branch (mirrors web's AdoptButton): names the untracked branch and adopts it
    /// (re-points the session) so Merge/diff act on the real work instead of a stale "✓ In main".
    private func adoptControl(worktreeBranch: String, busy: Bool) -> some View {
        HStack(spacing: 8) {
            Text(l10n.t(OrbitL10n.Sessions.consoleDivergedOn, ["branch": .text(worktreeBranch)]))
                .font(.orbitLabel.weight(.semibold)).foregroundStyle(.orange).lineLimit(1)
                .help(l10n.t(OrbitL10n.Sessions.consoleDivergedTip, ["worktree": .text(worktreeBranch), "tracked": .text(branch)]))
            WTPillButton(title: l10n.t(busy ? OrbitL10n.Sessions.consoleAdopting : OrbitL10n.Sessions.consoleAdopt),
                         tint: .orange, disabled: busy) {
                Task { await console.worktree.adopt() }
            }
        }
    }

    /// The idle/retry action as one unified split button: the primary "Merge to <default>" segment
    /// butted directly against the target-branch caret, sharing a single capsule + border with a 1pt
    /// hairline divider between them, so the caret reads as part of the button rather than a detached
    /// pill (the old `spacing: 4` + standalone caret capsule). No reported targets → a plain pill, no
    /// caret. The caret (MergeTargetCaret) opens the Merge into picker.
    private func mergeSplit(title: String, tint: Color, busy: Bool, primaryTarget: String?,
                            targets: [String], currentTarget: String?) -> some View {
        let c = busy ? Color.secondary : tint
        return HStack(spacing: 0) {
            Button { Task { await console.worktree.merge(target: primaryTarget) } } label: {
                // Middle truncation keeps both ends of a long project title readable; the row gives
                // the button its full width first (`statView` drops words instead).
                Text(title).font(.orbitLabel.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    .foregroundStyle(c)
                    .padding(.leading, 10).padding(.trailing, targets.isEmpty ? 10 : 9).padding(.vertical, 3)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(busy)
            if !targets.isEmpty {
                // Fixed height, NOT a bare `Rectangle().frame(width: 1)`: an unheighted Rectangle is
                // a greedy shape that expands vertically without bound, and since this HStack has no
                // height cap (the bar is only `minHeight: 30`) it stretched the whole split button —
                // and the enclosing Capsule — into a giant pill. 18pt sits ~3pt inside the button.
                Rectangle().fill(c.opacity(0.3)).frame(width: 1, height: 18)
                MergeTargetCaret(targets: targets, currentTarget: currentTarget, tint: c) { selectedTarget = $0 }
            }
        }
        .background(c.opacity(busy ? 0.08 : 0.14), in: Capsule())
        .overlay(Capsule().strokeBorder(c.opacity(0.3)))
    }
}

/// The split-button caret: opens the Merge into picker, which lists the repo's branches and takes a
/// typed name (docs/mocks/project-main-branch/02-ios.png). Rendered inside the merge split button's
/// shared capsule, so its label is a bare chevron (no pill of its own — the enclosing capsule +
/// hairline divider frame it).
private struct MergeTargetCaret: View {
    let targets: [String]
    let currentTarget: String?
    let tint: Color
    /// Called with the picked branch — the parent re-points the primary button to it; the merge is
    /// NOT run here, it waits for the primary button tap.
    let onPick: (String) -> Void
    @State private var showPicker = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        Button { showPicker = true } label: { caretLabel }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.consoleMergeChooseBranch))
            .sheet(isPresented: $showPicker) {
                MergeTargetPickerSheet(targets: targets, currentTarget: currentTarget, onPick: onPick)
            }
    }

    /// Bare chevron — no capsule of its own; it sits inside the split button's shared capsule.
    private var caretLabel: some View {
        Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold)).foregroundStyle(tint)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .contentShape(Rectangle())
    }
}

/// A searchable, height-capped list of branches to merge into (the iOS/macOS counterpart to web's
/// merge-target menu). A typed name the list doesn't hold is offered as itself, as `MainBranchPicker` does.
/// Medium-height on iOS so it never runs off-screen; picking a branch dismisses and re-points the
/// primary merge button (the merge itself waits for a tap on that button).
private struct MergeTargetPickerSheet: View {
    let targets: [String]
    let currentTarget: String?
    let onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @Environment(\.l10n) private var l10n

    private var filtered: [String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return q.isEmpty ? targets : targets.filter { $0.lowercased().contains(q) }
    }
    private var typed: String? { WorktreeBarLogic.typedTarget(query, targets: targets) }

    var body: some View {
        NavigationStack {
            List {
                ForEach(filtered, id: \.self) { b in
                    MergeTargetRow(branch: b, isCurrent: b == currentTarget) {
                        dismiss()
                        onPick(b)
                    }
                }
                if let typed {
                    Section {
                        Button {
                            dismiss()
                            onPick(typed)
                        } label: {
                            Text(RunSettings.useBranch(typed, l10n: l10n)).font(.orbitProse)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    } footer: {
                        // Styled here: a plain list on iPhone draws a footer like one of its rows.
                        Text(l10n.t(OrbitL10n.Sessions.consoleMergeTypedNote))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                            .listRowSeparator(.hidden)
                    }
                }
            }
            .listStyle(.plain)
            .softTopEdgeEffect()
            #if os(iOS)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: RunSettings.Words(l10n).typeABranch)
            .textInputAutocapitalization(.never)
            #else
            .searchable(text: $query, prompt: RunSettings.Words(l10n).typeABranch)
            #endif
            .autocorrectionDisabled()
            .overlay { if filtered.isEmpty && typed == nil { ContentUnavailableView.search } }
            .navigationTitle(l10n.t(OrbitL10n.Projects.worktreeMergeIntoTitle))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() } }
            }
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #else
        .frame(minWidth: 360, minHeight: 420)
        #endif
    }
}

/// One branch in the merge-target sheet, marked when it is the one the merge already points at.
private struct MergeTargetRow: View {
    let branch: String
    let isCurrent: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack(spacing: 8) {
                BranchLabelView(branch: branch).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if isCurrent {
                    Image(systemName: "checkmark").font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// "Commit" control shown while the live worktree is dirty (mirrors web `CommitButton`): idle →
/// Commit; pending → "Committing…"; error → "Retry commit". Disabled mid-turn (a half-built tree
/// would capture an inconsistent snapshot).
private struct WorktreeCommitControl: View {
    let console: ConsoleModel
    let detail: SessionDetail
    let turnActive: Bool
    @Environment(\.l10n) private var l10n

    var body: some View {
        let status = detail.commitStatus
        let busy = console.worktree.busy
        let pending = status == "pending"
        let title = l10n.t(pending ? OrbitL10n.Sessions.consoleCommitting
                           : (status == "error" ? OrbitL10n.Sessions.consoleRetryCommit : OrbitL10n.Sessions.approvalMergeCommit))
        WTPillButton(title: title, tint: status == "error" ? .red : .accentColor,
                     disabled: pending || turnActive || busy) {
            Task { await console.worktree.commit() }
        }
    }
}

/// A failed commit (mirrors web `CommitFailure`): what happened, why and what to do, with git's own
/// words behind "Show git output" for whoever is debugging. Keyed on the error by its parent, so a
/// new failure starts folded again.
private struct WorktreeCommitFailureView: View {
    let console: ConsoleModel
    let failure: WorktreeBarLogic.CommitFailure
    let branch: String
    @State private var showGitOutput = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle.fill")
                Text(failure.headline)
            }
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(Color.red)
            Text(failure.why)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            HStack(spacing: 12) {
                let busy = console.worktree.busy
                WTPillButton(title: l10n.t(busy ? OrbitL10n.Sessions.consoleMergeResuming : OrbitL10n.Common.resolveInSession),
                             tint: .red, disabled: busy) {
                    Task { await console.worktree.resolveCommitInSession(branch: branch, why: failure.why) }
                }
                if failure.gitOutput != nil {
                    Button { showGitOutput.toggle() } label: {
                        HStack(spacing: 3) {
                            Text(l10n.t(showGitOutput ? OrbitL10n.Projects.worktreeHideGitOutput : OrbitL10n.Projects.worktreeShowGitOutput))
                            Image(systemName: showGitOutput ? "chevron.down" : "chevron.right")
                        }
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(l10n.t(showGitOutput ? OrbitL10n.Sessions.transcriptFilterShown : OrbitL10n.Projects.worktreeGitOutputHidden))
                }
            }
            .padding(.top, 2)
            if showGitOutput, let gitOutput = failure.gitOutput {
                Text(gitOutput)
                    .font(.orbitMonoFine)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .contextMenu {
            Button { copy(failure.why) } label: {
                Label(l10n.t(OrbitL10n.Projects.worktreeCopyFailureReason), systemImage: "doc.on.doc")
            }
            if let gitOutput = failure.gitOutput {
                Button { copy(gitOutput) } label: {
                    Label(l10n.t(OrbitL10n.Projects.worktreeCopyGitOutput), systemImage: "terminal")
                }
            }
        }
    }

    private func copy(_ text: String) {
        PlatformPasteboard.copyString(text)
        PlatformHaptics.success()
    }
}

/// A merge conflict (mirrors web's conflict panel): what happened, then the by-hand recipe as two
/// steps — where each runs above its command, which a click copies — with git's own words behind
/// "Show git output". Keyed on the error by its parent, so a new conflict starts folded again.
private struct WorktreeMergeConflictView: View {
    let conflict: WorktreeBarLogic.MergeConflict
    @State private var showGitOutput = false
    @State private var copied: String?
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle.fill")
                Text(conflict.headline)
            }
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(Color.red)
            why
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(Array(conflict.steps.enumerated()), id: \.offset) { i, step in
                HStack(alignment: .top, spacing: 8) {
                    Text("\(i + 1)")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .background(Color.primary.opacity(0.06), in: Circle())
                    VStack(alignment: .leading, spacing: 3) {
                        Text(step.place)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                        Button { copy(step.command) } label: {
                            Text(copied == step.command ? l10n.t(OrbitL10n.Sessions.transcriptCopied) : step.command)
                                .font(.orbitMono)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                        .help(l10n.t(OrbitL10n.Sessions.ownerRequestStepCopy))
                        .accessibilityLabel(l10n.t(OrbitL10n.Projects.worktreeCopyCommand, ["command": .text(step.command)]))
                    }
                }
                .padding(.top, 2)
            }
            if conflict.gitOutput != nil {
                Button { showGitOutput.toggle() } label: {
                    HStack(spacing: 3) {
                        Text(l10n.t(showGitOutput ? OrbitL10n.Projects.worktreeHideGitOutput : OrbitL10n.Projects.worktreeShowGitOutput))
                        Image(systemName: showGitOutput ? "chevron.down" : "chevron.right")
                    }
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityValue(l10n.t(showGitOutput ? OrbitL10n.Sessions.transcriptFilterShown : OrbitL10n.Projects.worktreeGitOutputHidden))
                .padding(.top, 2)
            }
            if showGitOutput, let gitOutput = conflict.gitOutput {
                Text(gitOutput)
                    .font(.orbitMonoFine)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .contextMenu {
            if let gitOutput = conflict.gitOutput {
                Button { copy(gitOutput) } label: {
                    Label(l10n.t(OrbitL10n.Projects.worktreeCopyGitOutput), systemImage: "terminal")
                }
            }
        }
    }

    /// The why, with the button it names in the primary colour and semibold (web's `<b>`).
    private var why: Text {
        let button = l10n.t(OrbitL10n.Common.resolveInSession)
        guard let range = conflict.why.range(of: button) else { return Text(conflict.why) }
        return Text(conflict.why[..<range.lowerBound])
            + Text(button).fontWeight(.semibold).foregroundColor(.primary)
            + Text(conflict.why[range.upperBound...])
    }

    private func copy(_ text: String) {
        PlatformPasteboard.copyString(text)
        PlatformHaptics.success()
        copied = text
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if copied == text { copied = nil }
        }
    }
}

/// A compact tinted pill button used for the Commit / Merge / Resolve actions.
private struct WTPillButton: View {
    let title: String
    var tint: Color = .accentColor
    var disabled: Bool = false
    let action: () -> Void

    var body: some View {
        let c = disabled ? Color.secondary : tint
        Button(action: action) {
            Text(title)
                .font(.orbitLabel.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, 10).padding(.vertical, 3)
                .foregroundStyle(c)
                .background(c.opacity(disabled ? 0.08 : 0.14), in: Capsule())
                .overlay(Capsule().strokeBorder(c.opacity(0.3)))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
    }
}

/// A quiet status chip (e.g. "✓ Merged", "✓ In main").
private struct WTChip: View {
    let title: String
    var color: Color = .green
    var body: some View {
        Text(title).font(.orbitLabel.weight(.semibold)).foregroundStyle(color).lineLimit(1)
    }
}

// MARK: - diff sheet

/// The changed-file list + per-file unified diff, opened by tapping the bar (or a commit / All
/// changes in the macOS expanded commit list). The file list and its `+/−` stats come from the
/// (already-loaded) `changedFiles`; the diff is lazy.
struct DiffSheet: View {
    let console: ConsoleModel
    /// Specific commit picked from the expanded macOS worktree bar; nil uses the default opening target.
    var initialCommitSha: String? = nil
    /// Opened from somewhere that names no commit (the main checkout's changed-files link, or
    /// "All changes" / "Uncommitted changes" in the expanded bar): the whole branch, never the
    /// commit list (web parity: the drawer opens on All changes).
    var startOnAllChanges = false
    @Environment(\.dismiss) private var dismiss
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    /// The tab chosen by hand; nil until then, which reads as the opening tab.
    @State private var chosenTab: WorktreeBarLogic.DiffTab?
    @Environment(\.l10n) private var l10n

    var body: some View {
        // The Mac opens its own Worktree changes window instead (`ReviewWindows`).
        #if os(iOS)
        if WorktreeChangesColumns.fillsScreen(horizontalSizeClass) {
            WorktreeChangesColumns(console: console, initialCommitSha: initialCommitSha,
                                   startOnAllChanges: startOnAllChanges)
        } else {
            list
        }
        #else
        list
        #endif
    }

    @ViewBuilder private var list: some View {
        let files = console.worktree.detail?.changedFiles ?? []
        let detail = console.worktree.detail
        // Commits first (board session-commits-first/02-native B): the sheet opens on the branch's commits
        // when the runner reports any, with the file list one tab away; without them it is today's list.
        let commits = detail?.branchCommits ?? []
        let opening = WorktreeBarLogic.openingTab(commits: detail?.branchCommits)
        let tab = opening == nil ? WorktreeBarLogic.DiffTab.allChanges
            : (chosenTab ?? (startOnAllChanges ? .allChanges : opening!))
        NavigationStack {
            List {
                if tab == .commits {
                    Section {
                        if detail?.worktreeDirty == true {
                            // Work no commit holds yet: it is in All changes, as on the web.
                            Button { chosenTab = .allChanges } label: { PendingCommitRow() }
                                .buttonStyle(.plain)
                        }
                        ForEach(commits) { commit in
                            NavigationLink {
                                CommitDetailView(console: console, commit: commit, commits: commits,
                                                 branchFiles: files, worktreeDirty: detail?.worktreeDirty == true)
                            } label: {
                                BranchCommitRow(commit: commit)
                            }
                        }
                    } footer: {
                        if let based = WorktreeBarLogic.basedOn(mergeTarget: detail?.mergeTarget, baseSha: detail?.baseSha) {
                            Text(l10n.t(OrbitL10n.Projects.branchBasedOnFooter, ["base": .text(based)]))
                        }
                    }
                } else {
                    ForEach(files) { file in
                        NavigationLink {
                            DiffFileView(console: console, file: file)
                        } label: {
                            DiffFileRow(file: file)
                        }
                    }
                }
            }
            // The switcher stays above the list rather than in a section of it, which left a gap over and under it.
            .safeAreaInset(edge: .top, spacing: 0) {
                if opening != nil {
                    Picker(l10n.t(OrbitL10n.Sessions.optimizerShow), selection: Binding(get: { tab }, set: { chosenTab = $0 })) {
                        Text(commitsTabTitle(commits.count))
                            .tag(WorktreeBarLogic.DiffTab.commits)
                        Text(l10n.t(OrbitL10n.Projects.branchAllChangesCount, ["count": .text(String(files.count))]))
                            .tag(WorktreeBarLogic.DiffTab.allChanges)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    #if os(iOS)
                    .background(Color(uiColor: .systemGroupedBackground))
                    #endif
                }
            }
            #if os(iOS)
            .listSectionSpacing(.compact)
            .contentMargins(.top, 8, for: .scrollContent)
            #endif
            .navigationTitle(l10n.t(OrbitL10n.Macos.worktreeChanges))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(l10n.t(OrbitL10n.Common.done)) { dismiss() } }
            }
        }
        // Re-run when a heartbeat changes the file summary while this sheet stays open. The model's
        // generation fence cancels stale polling and lets the newest file set own the refresh.
        .task(id: files) { await console.worktree.loadDiff() }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 420)
        #endif
    }

    private func commitsTabTitle(_ n: Int) -> String {
        l10n.t(OrbitL10n.Projects.branchCommitsTab,
               ["count": .text(n >= WorktreeBarLogic.commitsMax ? "\(WorktreeBarLogic.commitsMax)+" : String(n))])
    }
}

/// One commit in the sheet's commit list: subject, then short sha · age · file count, and the label of a
/// commit the runner made itself (web `CommitRow`).
struct BranchCommitRow: View {
    let commit: BranchCommit
    /// The iPad's commit column has room for a subject's second line.
    var subjectLineLimit = 1
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 10) {
            Circle()
                .strokeBorder(saved == nil ? Color.clear : Color.secondary.opacity(0.6), lineWidth: 1.5)
                .background(Circle().fill(saved == nil ? Color.secondary : Color.clear))
                .frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(WorktreeBarLogic.subject(commit, l10n: l10n))
                    .font(.orbitLabel.weight(.semibold)).lineLimit(subjectLineLimit)
                HStack(spacing: 5) {
                    // The sha and the tag stay whole in a narrow row (the web's flex: none); the age gives way.
                    Text(WorktreeBarLogic.shortSha(commit.sha)).font(.orbitMonoFine).layoutPriority(1)
                    Text(meta)
                    if let saved {
                        Text(saved)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 4))
                            .layoutPriority(1)
                    }
                }
                .font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 6)
            // The commit's size at the row's end, as on the web's commit row.
            let stat = WorktreeBarLogic.commitStat(commit)
            (Text("+\(stat.add)").foregroundStyle(.green) + Text(" −\(stat.del)").foregroundStyle(.red))
                .font(.orbitMonoFine)
        }
        .padding(.vertical, 2)
    }

    private var saved: String? { WorktreeBarLogic.savedByLabel(commit.savedBy, l10n: l10n) }

    private var meta: String {
        let files = WorktreeBarLogic.fileCountLabel(commit.files.count, atLeast: commit.filesTruncated == true, l10n: l10n)
        if let ago = RelativeTime.ago(commit.committedAt) { return "· \(ago) · \(files)" }
        return "· \(files)"
    }
}

/// The commit list's first row while the worktree holds work no commit has.
struct PendingCommitRow: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 10) {
            Circle().strokeBorder(Color.orange, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2])).frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(l10n.t(OrbitL10n.Projects.branchPendingTitle)).font(.orbitLabel.weight(.semibold))
                Text(l10n.t(OrbitL10n.Projects.branchPendingMeta)).font(.orbitMeta).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
        .padding(.vertical, 2)
    }
}

/// A commit, pushed from the list (board 02-native C): its message first, the why, then only its own
/// files. A file opens the branch's diff of it: patches are per branch, which the note under the files
/// says when that differs from this commit alone.
struct CommitDetailView: View {
    let console: ConsoleModel
    let commit: BranchCommit
    let commits: [BranchCommit]
    let branchFiles: [SessionChangedFile]
    let worktreeDirty: Bool
    @Environment(\.l10n) private var l10n

    var body: some View {
        List {
            Section {
                CommitMessageView(commit: commit)
            }
            Section {
                ForEach(commit.changedFiles) { file in
                    // The branch's row for the file carries its status letter and is what the diff loads by.
                    let shown = branchFiles.first { $0.path == file.path } ?? file
                    NavigationLink {
                        DiffFileView(console: console, file: shown)
                    } label: {
                        DiffFileRow(file: SessionChangedFile(path: file.path, additions: file.additions,
                                                             deletions: file.deletions, status: shown.status))
                    }
                }
            } header: {
                Text(l10n.t(OrbitL10n.Projects.projectFactFiles))
            } footer: {
                if WorktreeBarLogic.commitDiffsShowMore(commit, among: commits, worktreeDirty: worktreeDirty) {
                    Text(WorktreeBarLogic.commitDiffsShowMoreNote(l10n: l10n))
                }
            }
        }
        .navigationTitle(WorktreeBarLogic.shortSha(commit.sha))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

/// A commit's message as the commit's own page and the iPad's file column open with it: subject, when, size,
/// then the body.
struct CommitMessageView: View {
    let commit: BranchCommit
    @Environment(\.l10n) private var l10n

    var body: some View {
        let stat = WorktreeBarLogic.commitStat(commit)
        VStack(alignment: .leading, spacing: 6) {
            Text(WorktreeBarLogic.subject(commit, l10n: l10n))
                .font(.headline).textSelection(.enabled)
            HStack(spacing: 5) {
                if let ago = RelativeTime.ago(commit.committedAt) {
                    Text(ago)
                    Text("·")
                }
                Text("+\(stat.add)").foregroundStyle(.green).font(.orbitMono)
                Text("−\(stat.del)").foregroundStyle(.red).font(.orbitMono)
                Text("· " + WorktreeBarLogic.fileCountLabel(commit.files.count, l10n: l10n))
                if let saved = WorktreeBarLogic.savedByLabel(commit.savedBy, l10n: l10n) { Text("· \(saved)") }
            }
            .font(.orbitMeta).foregroundStyle(.secondary)
            if let body = commit.body, !body.isEmpty {
                Text(body).font(.orbitLabel).textSelection(.enabled).padding(.top, 2)
            }
        }
        .padding(.vertical, 2)
    }
}

/// One row in the changed-file list: git status letter + path (dir dimmed) + `+/−` stat (or binary).
/// The merge recovery sheet lists its candidate diff with it too, so a diff has one look in the app.
struct DiffFileRow: View {
    let file: SessionChangedFile
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 8) {
            Text(String(file.status.prefix(1)).uppercased())
                .font(.orbitMonoFine.weight(.bold)).foregroundStyle(statusColor).frame(width: 14)
            pathText.font(.orbitMono).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 6)
            if file.additions < 0 || file.deletions < 0 {
                Text(l10n.t(OrbitL10n.Sessions.consoleDiffBinary)).font(.orbitMeta).foregroundStyle(.secondary)
            } else {
                (Text("+\(file.additions)").foregroundStyle(.green)
                    + Text(" −\(file.deletions)").foregroundStyle(.red))
                    .font(.orbitMonoFine)
            }
        }
    }

    private var pathText: Text {
        let i = file.path.lastIndex(of: "/")
        guard let i else { return Text(file.path) }
        let dir = String(file.path[..<file.path.index(after: i)])
        let name = String(file.path[file.path.index(after: i)...])
        return Text(dir).foregroundStyle(.secondary) + Text(name)
    }

    private var statusColor: Color {
        switch file.status.prefix(1).uppercased() {
        case "A": return .green
        case "D": return .red
        case "M": return .orange
        case "R": return .blue
        default:  return .secondary
        }
    }
}

/// One file's unified diff, colored per line (add green / del red / hunk dimmed). The patch text is
/// read live off the console so it appears the moment the lazy `/diff` fetch lands.
struct DiffFileView: View {
    let console: ConsoleModel
    let file: SessionChangedFile
    /// The phone wraps long lines to its width; the iPad's diff column scrolls them sideways instead.
    var wrapsLines = true
    @Environment(\.l10n) private var l10n

    // Cap the rendered lines so a huge file doesn't build a giant string; the runner already caps
    // the patch, but a large in-cap diff still gets trimmed for the preview.
    private static let lineCap = 1200

    var body: some View {
        if file.additions < 0 || file.deletions < 0 {
            WorktreeFilePreview(worktree: console.worktree, file: file)
                .id(file.path)
        } else {
            textDiff
        }
    }

    @ViewBuilder private var textDiff: some View {
        let patch = console.worktree.diff.first { $0.path == file.path }
        ScrollView(wrapsLines ? .vertical : [.vertical, .horizontal]) {
            if let text = patch?.patch, !text.isEmpty {
                let (attr, trimmed) = Self.colorize(text)
                VStack(alignment: .leading, spacing: 4) {
                    Text(attr).font(.orbitDiffLine).textSelection(.enabled)
                        .fixedSize(horizontal: !wrapsLines, vertical: false)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if trimmed {
                        Text(l10n.t(OrbitL10n.Projects.mergeRecoveryPreviewTrimmed)).font(.orbitMeta).foregroundStyle(.secondary)
                    } else if patch?.truncated == true {
                        Text(l10n.t(OrbitL10n.Projects.worktreeDiffTruncated)).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
                .padding(12)
            } else if patch?.truncated == true {
                placeholder(l10n.t(OrbitL10n.Projects.worktreeDiffTooLarge))
            } else if console.worktree.diffLoading {
                placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffLoading))
            } else if console.worktree.diffRefreshing {
                placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffRefreshing))
            } else {
                placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffNone))
            }
        }
        // A diff narrower than the column starts at its left edge, not centred.
        .defaultScrollAnchor(.topLeading)
        .navigationTitle(file.path)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func placeholder(_ s: String) -> some View {
        Text(s).font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .center).padding(.top, 40)
    }

    /// Build a per-line colored `AttributedString` from a unified diff, dropping git file-header
    /// noise (mirrors web's `parseUnifiedDiff`). Returns whether it was trimmed at the line cap.
    /// Also draws each file of a merge recovery's candidate diff.
    static func colorize(_ patch: String) -> (AttributedString, Bool) {
        var out = AttributedString()
        var count = 0
        var trimmed = false
        for raw in patch.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(raw)
            if line.hasPrefix("diff --git") || line.hasPrefix("index ") || line.hasPrefix("--- ")
                || line.hasPrefix("+++ ") || line.hasPrefix("new file") || line.hasPrefix("deleted file")
                || line.hasPrefix("old mode") || line.hasPrefix("new mode") || line.hasPrefix("similarity ")
                || line.hasPrefix("rename ") || line.hasPrefix("\\") {
                continue
            }
            if count >= lineCap { trimmed = true; break }
            var seg = AttributedString(line + "\n")
            if line.hasPrefix("@@") { seg.foregroundColor = .secondary }
            else if line.hasPrefix("+") { seg.foregroundColor = .green }
            else if line.hasPrefix("-") { seg.foregroundColor = .red }
            out += seg
            count += 1
        }
        return (out, trimmed)
    }
}

/// Background shells the agent launched, shown as a collapsible tray between the transcript and
/// approvals — a port of web's `BackgroundShellsTray`. Folded it is the Background row the shared
/// rule draws (`BackgroundRowRule`, board v2): "Background", the name in the tint and its mark,
/// several running names rotating, and the count; no row at all when the rule shows nothing. Tapped
/// open it is the list as ever — "Background processes · N running · N total", each row
/// (status · command · age) opening as an accordion to that shell's captured output tail.
struct BackgroundTrayView: View {
    @Environment(\.l10n) private var l10n
    let procs: [BackgroundProc]
    /// The background agents' and workflows' progress, by launching call (TranscriptState.taskProgress).
    var progress: [String: TaskProgress] = [:]
    /// What the folded row draws (`BackgroundRowRule.row`); nil hides the tray.
    let row: BackgroundRowRule.Row?
    /// The band is folded away (`TypingFold`, the folded pill): the names stop rotating.
    var paused = false
    /// Scrolls the conversation to a bg_run job's card (R1): whether it found one to scroll to.
    var revealJob: ((String) -> Bool)? = nil
    /// Whether a bg_run job's card is in the loaded conversation, for its opened row's Go to card.
    var hasJobCard: ((String) -> Bool)? = nil
    /// The owner's stop of a running bg_run job (R3).
    var stopJob: ((String) async throws -> Void)? = nil
    @State private var open = false
    @State private var expandedID: String? = nil
    /// Which of the rotating names shows, counted up for good and read modulo their number.
    @State private var turn = 0

    var body: some View {
        if let row {
            VStack(spacing: 0) {
                if open { header } else {
                    FoldedBandRowHeader(row: row, icon: "terminal", paused: paused, showSettledMark: true,
                                        open: $open, turn: $turn)
                }
                if open {
                    Divider().opacity(0.5)
                    // Web parity (.bg-tray-list: max-height 320px + overflow auto): cap the open
                    // list and scroll INSIDE it. Uncapped, a tall expanded row (multi-line command
                    // + a 16-line output tail) competes with the transcript for the console's
                    // vertical space, and when the screen can't fit it (iPhone) SwiftUI squeezes
                    // the row's Texts — a height-squeezed Text tail-truncates with "…" even with
                    // no lineLimit, so an expanded process showed only its first few lines. The
                    // plain branch keeps a short list at its natural height (a bare ScrollView is
                    // greedy: capped at 320 it would pad a two-row list out to 320 of empty chrome).
                    // And never below two rows' worth: with another card open above it, the band's
                    // share can run out first, and a scroll area with no floor is squeezed to nothing
                    // under its own header (`CreatedTasksCard.listFloor`, the same rule).
                    ViewThatFits(in: .vertical) {
                        rows
                        ScrollView { rows }
                            .frame(minHeight: CGFloat(min(procs.count, 2)) * 30, maxHeight: 320)
                    }
                }
            }
            // Match the worktree pill's floating-card language (rounded + hairline border + inset) so
            // the stack above the composer reads as one system, not a full-bleed grey strip. The
            // surface is a light translucent tint rather than the `.bar` material, which rendered muddy
            // and border-less — web uses a near-white subtle fill (`--bg-subtle`) here for the crisper look.
            .composerBandCard()
            .padding(.bottom, .composerBandGap)
        }
    }

    /// The open tray's accordion rows — one per shell. A computed var so both ViewThatFits
    /// branches render the identical stack.
    private var rows: some View {
        VStack(spacing: 0) {
            ForEach(procs) { proc in
                BackgroundRow(proc: proc, progress: progress[proc.id], expanded: expandedID == proc.id,
                              onToggle: {
                                  withAnimation(.easeOut(duration: 0.12)) {
                                      expandedID = expandedID == proc.id ? nil : proc.id
                                  }
                              },
                              // An opened bg_run job's row offers its Job card when the card is loaded; the
                              // tap itself opens the row in place (owner, 2026-12-17, replacing R1's
                              // tap-to-scroll; web parity: `BgShellRow` Go to card).
                              onGoToCard: WorktreeBarLogic.jobRowOffersCard(proc) && hasJobCard?(proc.id) == true
                                  ? { if revealJob?(proc.id) == true {
                                          withAnimation(.easeOut(duration: 0.12)) { open = false }
                                      } }
                                  : nil,
                              onStop: stopJob.flatMap { stop in
                                  WorktreeBarLogic.jobRowOffersStop(proc) ? { try await stop(proc.id) } : nil
                              })
            }
        }
    }

    private var runningCount: Int { procs.filter { $0.status == "running" }.count }

    private var countText: String {
        (runningCount > 0 ? l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": .text("\(runningCount)")]) + " · " : "")
            + l10n.t(OrbitL10n.Sessions.transcriptBackgroundTotal, ["count": .text("\(procs.count)")])
    }

    // MARK: the open list's header

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "terminal").font(.orbitMeta).foregroundStyle(.secondary)
            Text(l10n.t(OrbitL10n.Sessions.transcriptBackgroundTitle)).font(.orbitLabel.weight(.semibold))
            Text(countText).font(.orbitMeta).foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Image(systemName: open ? "chevron.down" : "chevron.right")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10).padding(.vertical, 3).frame(minHeight: 30)
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(.easeOut(duration: 0.12)) { open.toggle() } }
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(l10n.t(open ? OrbitL10n.Sessions.transcriptBackgroundHide : OrbitL10n.Projects.backgroundShow))
    }
}

struct FoldedBandRowHeader: View {
    let row: BackgroundRowRule.Row
    let icon: String
    let paused: Bool
    let showSettledMark: Bool
    @Binding var open: Bool
    @Binding var turn: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    var body: some View { folded(row) }

    // MARK: the folded row

    /// The names in turn while two or more run (and no failure is shown), else nil.
    private func rotating(_ row: BackgroundRowRule.Row) -> [BackgroundRowRule.Item]? {
        if case .rotate(let items, _, _) = row.name, items.count > 1 { return items }
        return nil
    }

    /// The name the row shows now.
    private func current(_ row: BackgroundRowRule.Row) -> BackgroundRowRule.Item {
        switch row.name {
        case .one(let item): return item
        case .rotate(let items, _, _): return items[turn % items.count]
        }
    }

    /// Rotation stops while the list is open, while the app is not in front and while the band is
    /// folded away; it starts again from where it was.
    private var rotationPaused: Bool { open || paused || scenePhase != .active }

    /// "Background", the name, the count and its mark: only the name moves, by a push from below,
    /// or — with Reduce Motion — a crossfade in place.
    private func folded(_ row: BackgroundRowRule.Row) -> some View {
        let item = current(row)
        let names = rotating(row)
        return HStack(spacing: 8) {
            Image(systemName: icon).font(.orbitMeta).foregroundStyle(.secondary)
            Text(row.label).font(.orbitLabel.weight(.semibold)).lineLimit(1).fixedSize()
            ZStack(alignment: .leading) {
                Text(item.name)
                    .font(.orbitLabel).foregroundStyle(.tint)
                    .lineLimit(1).truncationMode(item.truncate == .middle ? .middle : .tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .id(item.id)
                    .transition(reduceMotion ? .opacity : .push(from: .bottom))
            }
            .clipped()
            // The screen reader reads the row's own label, never a name that changes every 3 s.
            .accessibilityHidden(true)
            // The count, then the mark, at the right edge before the chevron, as AgentsBandRow ends.
            if !row.countParts.isEmpty {
                row.countParts.enumerated().reduce(Text("")) { line, part in
                    line + Text(part.offset == 0 ? "" : " · ")
                        + Text(part.element.text)
                }
                .font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1).fixedSize()
            }
            if showSettledMark || item.mark == .running { BackgroundRowMarkView(mark: item.mark) }
            Image(systemName: "chevron.right")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10).padding(.vertical, 3).frame(minHeight: 30)
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(.easeOut(duration: 0.12)) { open.toggle() } }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(row.accessibilityLabel)
        // A new set of running names starts again from the newest.
        .onChange(of: names?.map(\.id) ?? []) { _, _ in turn = 0 }
        // Restarted whenever the names or a pause condition change; a pause ends the loop.
        .task(id: RotationKey(ids: names?.map(\.id) ?? [], paused: rotationPaused)) {
            guard let names, !rotationPaused else { return }
            let perName = UInt64(BackgroundRowRule.rotatePerNameMs) * 1_000_000
            let change = Double(BackgroundRowRule.rotateChangeMs) / 1000
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: perName)
                if Task.isCancelled { return }
                withAnimation(.easeInOut(duration: change)) { turn = (turn + 1) % names.count }
            }
        }
    }

    private struct RotationKey: Equatable {
        let ids: [String]
        let paused: Bool
    }

}

/// The folded row's mark: the list row's own spinner and SF Symbols (`BackgroundRow.statusIcon`).
/// The spinner is the app's one running mark (`SpinnerGlyph`, as on a running session), not the
/// system activity indicator, so the bars above the composer do not show two kinds of loading.
private struct BackgroundRowMarkView: View {
    let mark: BackgroundRowRule.Mark

    var body: some View {
        switch mark {
        case .running: SpinnerGlyph(color: .accentColor)
        case .done:    Image(systemName: "checkmark.circle.fill").font(.orbitLabel).foregroundStyle(.green)
        case .failed:  Image(systemName: "xmark.circle.fill").font(.orbitLabel).foregroundStyle(.red)
        case .killed:  Image(systemName: "stop.circle").font(.orbitLabel).foregroundStyle(.secondary)
        }
    }
}

/// One background-shell row: a folded head (status · command · age) that expands to the
/// captured output tail (or an empty-state note). Mirrors web's `BgShellRow`.
private struct BackgroundRow: View {
    let proc: BackgroundProc
    var progress: TaskProgress? = nil
    let expanded: Bool
    let onToggle: () -> Void
    /// Scrolls to this bg_run job's card; nil when it is not a job or its card is not loaded.
    var onGoToCard: (() -> Void)? = nil
    /// A running bg_run job its runner can stop (R3); nil for anything else.
    var onStop: (() async throws -> Void)? = nil
    @State private var asking = false
    @State private var stopFailed: String?
    @Environment(\.l10n) private var l10n

    /// An async agent or a workflow rather than a shell: named by kind, and opening to its progress.
    private var isTask: Bool { proc.kind == "agent" || proc.kind == "workflow" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                statusIcon.frame(width: 18)
                if isTask {
                    Text(l10n.t(proc.kind == "workflow" ? OrbitL10n.Sessions.transcriptToolWorkflow : OrbitL10n.Sessions.approvalAgent))
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Color.gray.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                }
                Text(proc.description ?? proc.command ?? l10n.t(OrbitL10n.Sessions.transcriptBackgroundProcess))
                    .font(.orbitMono).lineLimit(1).truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let ts = proc.startedAt, let rel = RelativeTime.format(ts).map(l10n.agoWords) {
                    Text(rel).font(.orbitMeta).foregroundStyle(.secondary)
                }
                if onStop != nil {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptStop)) { asking = true }
                        .buttonStyle(.plain).font(.orbitMeta).foregroundStyle(.tint)
                        .accessibilityIdentifier("bg-job-stop")
                }
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.orbitMeta).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
            .onTapGesture(perform: onToggle)
            .orbitConfirmation(l10n.t(OrbitL10n.Sessions.transcriptJobStopTitle), isPresented: $asking) {
                Button(l10n.t(OrbitL10n.Sessions.transcriptStop), role: .destructive) {
                    guard let onStop else { return }
                    Task {
                        do { try await onStop(); stopFailed = nil } catch { stopFailed = APIClient.failureReason(error) }
                    }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            }
            if let stopFailed {
                Text(stopFailed).font(.orbitMeta).foregroundStyle(.red).padding(.leading, 26)
            }
            // Where a running workflow is, or what a running agent is on — the row's second line.
            if isTask, proc.status == "running", let progress, let line = TaskProgressCopy.trayLine(progress, l10n: l10n) {
                Text(line).font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
                    .padding(.leading, 26)
            }
            if expanded && isTask {
                if let progress {
                    TaskProgressView(progress: progress)
                } else {
                    Text(l10n.t(OrbitL10n.Sessions.transcriptNoProgress))
                        .font(.orbitMeta).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if expanded {
                // When a human description supplies the title above, surface the actual command too —
                // otherwise it's lost (web parity: BgShellRow renders `<Pre command prompt>` here).
                if proc.description != nil, let cmd = proc.command {
                    ToolBodyView(kind: .command(cmd))
                }
                if proc.outputTail.isEmpty {
                    Text(l10n.t(OrbitL10n.Sessions.transcriptBackgroundNoOutput))
                        .font(.orbitMeta).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    CollapsibleMono(text: proc.outputTail)
                        .padding(.horizontal, 9).padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                }
                if let onGoToCard {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptGoToCard), action: onGoToCard)
                        .buttonStyle(.plain).font(.orbitMeta).foregroundStyle(.tint)
                        .accessibilityIdentifier("bg-job-go-to-card")
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
    }

    /// Status glyph mirroring web's `BgStatusIcon`. The live spinner is the folded row's own
    /// (`SpinnerGlyph`), so the row keeps its mark when tapped open.
    @ViewBuilder private var statusIcon: some View {
        switch proc.status {
        case "running":   SpinnerGlyph(color: .accentColor)
        case "completed": Image(systemName: "checkmark.circle.fill").font(.orbitLabel).foregroundStyle(.green)
        case "failed":    Image(systemName: "xmark.circle.fill").font(.orbitLabel).foregroundStyle(.red)
        case "killed":    Image(systemName: "stop.circle").font(.orbitLabel).foregroundStyle(.secondary)
        default:          Image(systemName: "minus.circle").font(.orbitLabel).foregroundStyle(.secondary)
        }
    }
}

// MARK: - main checkout bar

/// "● Main checkout  main  3 uncommitted files   Review" — or "Clean · 1 commit not pushed   Push to
/// origin/main". Read from the workspace's heartbeat counts (`MainCheckoutBar`): absent while the
/// checkout is clean with nothing to push, or while an older runner reports no counts; without the
/// runner's capability it still says what it sees, with no buttons. Dirty isn't broken: grey, never red.
struct MainCheckoutBarView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel

    var body: some View {
        let ctx = MainCheckoutContext(app: app, console: console)
        if let workspaceID = ctx.workspaceID,
           let bar = MainCheckoutBar.make(health: ctx.workspace?.repoHealth,
                                          isolationStatus: console.worktree.detail?.isolationStatus,
                                          isolated: ctx.isolated, actionsSupported: ctx.actionsSupported,
                                          commitsListed: console.mainCheckout.commitsListed == true,
                                          l10n: l10n) {
            let model = console.mainCheckout
            HStack(spacing: 8) {
                Button { if ctx.actionsSupported { model.openReview(workspaceID: workspaceID) } } label: {
                    // Whole words first; a phone's narrower row takes the short status, then drops the
                    // label, and only then truncates (the branch never gives way to the status).
                    ViewThatFits(in: .horizontal) {
                        summary(bar, label: true, status: bar.status)
                        summary(bar, label: true, status: bar.shortStatus)
                        summary(bar, label: false, status: bar.shortStatus)
                        summary(bar, label: false, status: bar.shortStatus, truncates: true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .layoutPriority(1)
                if let review = bar.reviewLabel {
                    WTPillButton(title: review) { model.openReview(workspaceID: workspaceID) }.fixedSize()
                }
                if let push = bar.pushLabel {
                    WTPillButton(title: push, disabled: model.sending) {
                        Task { await model.push(workspaceID: workspaceID); app.refreshMainCheckoutSoon() }
                    }
                    .fixedSize()
                }
            }
            .frame(minHeight: 24)
            .padding(.horizontal, 10).padding(.vertical, 3)
            .composerBandCard()
            .padding(.bottom, .composerBandGap)
            .accessibilityIdentifier("main-checkout-bar")
            // A › needs the snapshot: read it once while commits are counted, to tell a runner that lists
            // them from an older one that doesn't.
            .task(id: "\(workspaceID)-\(bar.ahead)") {
                if bar.ahead > 0 { await model.learnCommitsListed(workspaceID: workspaceID) }
            }
        }
    }

    private func summary(_ bar: MainCheckoutBar, label: Bool, status: String, truncates: Bool = false) -> some View {
        HStack(spacing: 6) {
            Circle().fill(bar.dirty ? Color.orange : Color.secondary.opacity(0.6))
                .frame(width: 6, height: 6)
            if label {
                Text(MainCheckoutCopy.Words(l10n).label).font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(1).fixedSize()
            }
            if let branch = bar.branch {
                Text(branch).font(.orbitMono).lineLimit(1).fixedSize()
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.secondary.opacity(0.35)))
            }
            Text(status).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                .fixedSize(horizontal: !truncates, vertical: false)
            // Right after the words: a phone's status gives way before the › does (the branch never does).
            if bar.caret {
                Text("›").font(.orbitLabel).foregroundStyle(.secondary).fixedSize()
            }
            Spacer(minLength: 4)
        }
    }
}

#if os(iOS)
import SwiftUI
import OrbitKit

/// A session's Worktree changes on a wide iPad (board docs/mocks/ipad-worktree-changes), opened full screen:
/// All changes and the branch's commits, the picked one's files, and a file's diff side by side. It is the Mac
/// window's layout (`WorktreeReviewView`) with the phone's content: a flat file list and the unified diff.
/// Portrait folds the first column behind the sidebar button; a narrow window keeps the phone's sheet (`DiffSheet`).
struct WorktreeChangesColumns: View {
    let console: ConsoleModel
    /// A commit picked from the bar; nil opens on the newest commit.
    var initialCommitSha: String? = nil
    /// Opened from somewhere that names no commit: start on All changes.
    var startOnAllChanges = false

    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    /// The commit shown; nil is All changes.
    @State private var openCommit: String?
    @State private var openPath: String?
    @State private var opened = false
    @State private var columns = NavigationSplitViewVisibility.all
    /// Wide enough for all three columns (landscape); narrower, the first folds behind the sidebar button.
    @State private var wide = true

    /// Narrower than this (a portrait iPad), the diff would get too little room beside three columns.
    private static let allColumnsWidth: CGFloat = 1100

    /// Whether Worktree changes opens full screen in columns rather than as the phone's sheet.
    static func fillsScreen(_ horizontalSizeClass: UserInterfaceSizeClass?) -> Bool {
        horizontalSizeClass == .regular
    }

    private enum Pick: Hashable {
        case all
        case commit(String)
    }

    var body: some View {
        let detail = console.worktree.detail
        let files = detail?.changedFiles ?? []
        let commits = detail?.branchCommits ?? []
        let commit = commits.first { $0.sha == openCommit }
        let shown = commit.map { Self.files(of: $0, branchFiles: files) } ?? files
        let order = shown.map(\.path)
        let active = shown.first { $0.path == openPath }
        let nav = WorktreeDiff.navigation(order: order, active: active?.path)

        NavigationSplitView(columnVisibility: $columns) {
            changesColumn(commits: commits, files: files, detail: detail)
                .navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 400)
        } content: {
            filesColumn(commit: commit, commits: commits, files: shown, worktreeDirty: detail?.worktreeDirty == true)
                .navigationSplitViewColumnWidth(min: 260, ideal: 330, max: 440)
        } detail: {
            Group {
                if let active {
                    DiffFileView(console: console, file: active, wrapsLines: false).id(active.path)
                } else {
                    Text(l10n.t(shown.isEmpty ? OrbitL10n.Projects.worktreeNoChanges : OrbitL10n.Sessions.consoleDiffSelect))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .toolbar { toolbar(nav: nav) }
        }
        .background {
            GeometryReader { g in
                Color.clear.onChange(of: g.size.width >= Self.allColumnsWidth, initial: true) { _, isWide in
                    wide = isWide
                    columns = isWide ? .all : .doubleColumn
                }
            }
        }
        .onAppear { openFirst(commits: commits, files: files) }
        .onChange(of: commits.map(\.sha)) { _, _ in openFirst(commits: commits, files: files) }
        .onChange(of: order) { _, order in
            // The list moved under the shown file (a heartbeat, a commit): show the first one again.
            if openPath.map({ !order.contains($0) }) ?? true { openPath = Self.firstViewable(shown) }
        }
        // Re-run when a heartbeat changes the file summary while this stays open. The model's generation fence
        // cancels stale polling and lets the newest file set own the refresh.
        .task(id: files) { await console.worktree.loadDiff() }
    }

    // MARK: opening

    private func openFirst(commits: [BranchCommit], files: [SessionChangedFile]) {
        guard !opened, console.worktree.detail != nil else { return }
        opened = true
        if startOnAllChanges {
            openAll(files)
        } else if let picked = commits.first(where: { $0.sha == initialCommitSha }) ?? commits.first {
            open(commit: picked, branchFiles: files)
        } else {
            openAll(files)
        }
    }

    private func open(commit: BranchCommit, branchFiles: [SessionChangedFile]) {
        openCommit = commit.sha
        openPath = Self.firstViewable(Self.files(of: commit, branchFiles: branchFiles))
    }

    private func openAll(_ files: [SessionChangedFile]) {
        openCommit = nil
        openPath = Self.firstViewable(files)
    }

    /// A commit's own files, with the branch's status letter (the branch's row is what the diff loads by).
    private static func files(of commit: BranchCommit, branchFiles: [SessionChangedFile]) -> [SessionChangedFile] {
        commit.changedFiles.map { f in
            SessionChangedFile(path: f.path, additions: f.additions, deletions: f.deletions,
                               status: branchFiles.first { $0.path == f.path }?.status ?? f.status)
        }
    }

    /// The first file with a text diff, else the first file: the diff column is never empty when it can help it.
    private static func firstViewable(_ files: [SessionChangedFile]) -> String? {
        (files.first { $0.additions >= 0 && $0.deletions >= 0 } ?? files.first)?.path
    }

    // MARK: columns

    /// All changes, then the branch's commits, newest first, and the branch's base at the foot.
    private func changesColumn(commits: [BranchCommit], files: [SessionChangedFile],
                               detail: SessionDetail?) -> some View {
        let pick = Binding<Pick?>(
            get: { openCommit.map(Pick.commit) ?? .all },
            set: { picked in
                switch picked {
                case .commit(let sha):
                    if let c = commits.first(where: { $0.sha == sha }) { open(commit: c, branchFiles: files) }
                case .all: openAll(files)
                case nil: break
                }
                // Picked from the column unfolded over a portrait screen: fold it away again.
                if !wide { columns = .doubleColumn }
            })
        return List(selection: pick) {
            Section(l10n.t(OrbitL10n.Sessions.approvalMergeChanges)) {
                HStack {
                    Label(l10n.t(OrbitL10n.Projects.branchAllChanges), systemImage: "square.stack")
                    Spacer(minLength: 4)
                    Text("\(files.count)").foregroundStyle(.secondary).monospacedDigit()
                }
                .tag(Pick.all)
            }
            if !commits.isEmpty {
                Section {
                    if detail?.worktreeDirty == true {
                        // Work no commit holds yet: it is in All changes, as on the phone.
                        Button { openAll(files) } label: { PendingCommitRow() }
                            .buttonStyle(.plain)
                    }
                    ForEach(commits) { c in
                        BranchCommitRow(commit: c, subjectLineLimit: 2).tag(Pick.commit(c.sha))
                    }
                } header: {
                    Text(commits.count >= WorktreeBarLogic.commitsMax
                         ? l10n.t(OrbitL10n.Projects.branchCommitsTab, ["count": .text("\(WorktreeBarLogic.commitsMax)+")])
                         : l10n.t(OrbitL10n.Projects.branchCommitsHeader))
                } footer: {
                    if let based = WorktreeBarLogic.basedOn(mergeTarget: detail?.mergeTarget, baseSha: detail?.baseSha) {
                        Text(l10n.t(OrbitL10n.Projects.branchBasedOnFooter, ["base": .text(based)]))
                    }
                }
            }
        }
        .navigationTitle(l10n.t(OrbitL10n.Macos.worktreeChanges))
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The picked commit's message and its own files, or every file on the branch.
    private func filesColumn(commit: BranchCommit?, commits: [BranchCommit], files: [SessionChangedFile],
                             worktreeDirty: Bool) -> some View {
        List(selection: $openPath) {
            if let commit {
                Section { CommitMessageView(commit: commit) }
            }
            Section {
                ForEach(files) { file in
                    DiffFileRow(file: file).tag(file.path)
                }
            } header: {
                Text(WorktreeBarLogic.fileCountLabel(files.count, l10n: l10n))
            } footer: {
                if let commit, WorktreeBarLogic.commitDiffsShowMore(commit, among: commits, worktreeDirty: worktreeDirty) {
                    Text(WorktreeBarLogic.commitDiffsShowMoreNote(l10n: l10n))
                }
            }
        }
        .navigationTitle(commit.map { WorktreeBarLogic.shortSha($0.sha) } ?? l10n.t(OrbitL10n.Projects.branchAllChanges))
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: toolbar

    @ToolbarContentBuilder
    private func toolbar(nav: WorktreeDiff.Navigation) -> some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            Button { if let p = nav.previous { openPath = p } } label: { Label(l10n.t(OrbitL10n.Macos.previousFile), systemImage: "chevron.up") }
                .disabled(nav.previous == nil)
                .keyboardShortcut(.upArrow, modifiers: [.command, .option])
            Button { if let p = nav.next { openPath = p } } label: { Label(l10n.t(OrbitL10n.Macos.nextFile), systemImage: "chevron.down") }
                .disabled(nav.next == nil)
                .keyboardShortcut(.downArrow, modifiers: [.command, .option])
        }
        ToolbarItem(placement: .confirmationAction) { Button(l10n.t(OrbitL10n.Common.done)) { dismiss() } }
    }
}
#endif

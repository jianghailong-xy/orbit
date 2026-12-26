#if os(macOS)
import SwiftUI
import AppKit
import OrbitKit

// The Mac's review windows (board docs/mocks/macos-worktree-review-window): a session's Worktree changes and a
// workspace's Main checkout each open in a window of their own, not a sheet, so the session window stays usable
// beside them. One window per session (per workspace); opening it again brings it to the front.

/// What the review windows open on. A window is keyed by its session (workspace) id alone, so opening it again
/// finds the same window; what it should show when it comes forward travels here.
@MainActor
@Observable
final class ReviewWindows {
    static let shared = ReviewWindows()

    static let worktreeWindowID = "worktree-changes"
    static let mainCheckoutWindowID = "main-checkout"

    struct WorktreeStart: Equatable {
        /// The commit picked in the bar's commit list; nil opens on All changes or the newest commit.
        var commitSha: String?
        var allChanges: Bool
        /// A new value each time the window is asked for, so asking again for the same commit still selects it.
        var nonce = UUID()
    }

    struct MainCheckoutOpener {
        let model: MainCheckoutModel
        /// The session it was opened from: Ask the agent writes into its composer. Nil from a workspace's settings.
        let console: ConsoleModel?
    }

    private(set) var worktreeStarts: [String: WorktreeStart] = [:]
    /// Read by `MainCheckoutWindow`; a window restored at launch, with no opener, files its own here.
    var mainCheckoutOpeners: [String: MainCheckoutOpener] = [:]

    func openWorktree(_ openWindow: OpenWindowAction, sessionID: String, commitSha: String?, allChanges: Bool) {
        worktreeStarts[sessionID] = WorktreeStart(commitSha: commitSha, allChanges: allChanges)
        placeForOpener(Self.worktreeWindowID + ":" + sessionID)
        openWindow(id: Self.worktreeWindowID, value: sessionID)
    }

    func openMainCheckout(_ openWindow: OpenWindowAction, workspaceID: String, model: MainCheckoutModel,
                          console: ConsoleModel?) {
        mainCheckoutOpeners[workspaceID] = MainCheckoutOpener(model: model, console: console)
        placeForOpener(Self.mainCheckoutWindowID + ":" + workspaceID)
        openWindow(id: Self.mainCheckoutWindowID, value: workspaceID)
    }

    // MARK: fullscreen (board 02-fullscreen, A)
    // Opened from a fullscreen window, a review window floats in that window's Space, as Mail's new message does,
    // instead of taking a fullscreen Space of its own and sliding the session out of sight. It cannot go
    // fullscreen itself while it floats; once the session window leaves fullscreen it is an ordinary window again.

    /// The open review windows, by "<window id>:<value>".
    @ObservationIgnored private let windows = NSMapTable<NSString, NSWindow>.strongToWeakObjects()
    /// Windows asked for from a fullscreen window that have not appeared yet.
    @ObservationIgnored private var pendingOverFullScreen: Set<String> = []
    @ObservationIgnored private var fullScreenExit: NSObjectProtocol?

    private init() {
        fullScreenExit = NotificationCenter.default.addObserver(
            forName: NSWindow.didExitFullScreenNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                let shared = ReviewWindows.shared
                for case let window as NSWindow in shared.windows.objectEnumerator() ?? NSEnumerator() {
                    Self.setOverFullScreen(window, false)
                }
            }
        }
    }

    /// Before a review window is asked for: where should it go, given the window the click came from?
    private func placeForOpener(_ key: String) {
        let over = (NSApp.keyWindow ?? NSApp.mainWindow)?.styleMask.contains(.fullScreen) == true
        if let window = windows.object(forKey: key as NSString) {
            // Already open: fronting it pulls it into this Space rather than sliding over to its own.
            Self.setOverFullScreen(window, over)
        } else if over {
            pendingOverFullScreen.insert(key)
        } else {
            pendingOverFullScreen.remove(key)
        }
    }

    /// A review window's view reached its `NSWindow`, before it is first shown.
    func attach(_ window: NSWindow, key: String) {
        windows.setObject(window, forKey: key as NSString)
        if pendingOverFullScreen.remove(key) != nil { Self.setOverFullScreen(window, true) }
    }

    private static func setOverFullScreen(_ window: NSWindow, _ over: Bool) {
        // A window that is itself fullscreen keeps its Space; fronting it goes there.
        guard !window.styleMask.contains(.fullScreen) else { return }
        if over {
            window.collectionBehavior.remove(.fullScreenPrimary)
            window.collectionBehavior.insert([.fullScreenAuxiliary, .moveToActiveSpace])
        } else {
            window.collectionBehavior.remove([.fullScreenAuxiliary, .moveToActiveSpace])
        }
    }
}

/// Hands a review window's `NSWindow` to `ReviewWindows` (`viewDidMoveToWindow`: the window is not attached yet
/// in `makeNSView`).
private struct ReviewWindowHook: NSViewRepresentable {
    let key: String
    func makeNSView(context: Context) -> NSView { HookView(key: key) }
    func updateNSView(_ nsView: NSView, context: Context) {}

    private final class HookView: NSView {
        let key: String
        init(key: String) {
            self.key = key
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { ReviewWindows.shared.attach(window, key: key) }
        }
    }
}

// MARK: - Worktree changes window

/// A session's Worktree changes window. It reads through that session's console, whichever session the main
/// window has open, and keeps the detail fresh itself while it is open.
struct WorktreeChangesWindow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let sessionID: String
    @State private var console: ConsoleModel?

    var body: some View {
        Group {
            if let console {
                WorktreeReviewView(console: console)
            } else {
                Text(l10n.t(app.signedIn ? OrbitL10n.Common.loading : OrbitL10n.Projects.worktreeSignInToSeeChanges))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .navigationTitle(l10n.t(OrbitL10n.Macos.worktreeChanges))
            }
        }
        .frame(minWidth: WorktreeDiff.sheetMinimum.width, minHeight: WorktreeDiff.sheetMinimum.height)
        .background(ReviewWindowHook(key: ReviewWindows.worktreeWindowID + ":" + sessionID))
        .task(id: app.signedIn) {
            guard app.signedIn, console == nil else { return }
            console = app.consoleRegistry?.model(for: sessionID)
        }
    }
}

/// A workspace's Main checkout window: the review the sheet showed, with the model of whoever opened it.
struct MainCheckoutWindow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let workspaceID: String

    var body: some View {
        Group {
            if let opener = ReviewWindows.shared.mainCheckoutOpeners[workspaceID] {
                MainCheckoutReviewSheet(model: opener.model, workspaceID: workspaceID, console: opener.console)
            } else {
                Text(l10n.t(app.signedIn ? OrbitL10n.Common.loading : OrbitL10n.Projects.worktreeSignInToSeeCheckout))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .navigationTitle(MainCheckoutCopy.Words(l10n).label)
            }
        }
        .background(ReviewWindowHook(key: ReviewWindows.mainCheckoutWindowID + ":" + workspaceID))
        .task(id: app.signedIn) {
            // Restored at launch, nobody opened it: read the checkout with a model of its own.
            guard app.signedIn, ReviewWindows.shared.mainCheckoutOpeners[workspaceID] == nil,
                  let model = app.makeMainCheckoutModel() else { return }
            ReviewWindows.shared.mainCheckoutOpeners[workspaceID] = .init(model: model, console: nil)
        }
    }
}

/// The three columns (board ①): All changes and the branch's commits, then the picked one's files as a folder
/// outline, then the file's diff. Previous / Next File and Unified / Split are in the toolbar and the View menu.
struct WorktreeReviewView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel

    @AppStorage("wt-diff-mode") private var modeRaw = WorktreeDiff.Mode.default.rawValue
    /// The commit shown; nil is All changes.
    @State private var openCommit: String?
    @State private var openPath: String?
    @State private var opened = false
    /// Folder rows opened or shut by hand, by path; the rest follow `Folder.binaryOnly`.
    @State private var shut: [String: Bool] = [:]

    private enum Pick: Hashable {
        case all
        case commit(String)
    }

    var body: some View {
        let detail = console.worktree.detail
        let files = detail?.changedFiles ?? []
        let commits = detail?.branchCommits ?? []
        let commit = commits.first { $0.sha == openCommit }
        // A commit's files carry the branch's status letter where the branch still changes them.
        let shown = commit.map { c in
            c.changedFiles.map { f in
                SessionChangedFile(path: f.path, additions: f.additions, deletions: f.deletions,
                                   status: files.first { $0.path == f.path }?.status ?? "")
            }
        } ?? files
        let tree = WorktreeDiff.tree(shown)
        let order = WorktreeDiff.treeOrder(tree).map(\.path)
        let active = shown.first { $0.path == openPath }
        let nav = WorktreeDiff.navigation(order: order, active: active?.path)
        let branch = branch(detail)
        let start = ReviewWindows.shared.worktreeStarts[console.sessionID]

        NavigationSplitView {
            changesColumn(commits: commits, files: files, branch: branch)
                .navigationSplitViewColumnWidth(min: 200, ideal: 250, max: 380)
        } content: {
            filesColumn(tree: tree, count: shown.count)
                .navigationSplitViewColumnWidth(min: 200, ideal: 270, max: 440)
        } detail: {
            if detail != nil, branch == nil, files.isEmpty {
                placeholder(l10n.t(OrbitL10n.Projects.worktreeNoLongerAvailable))
            } else {
                pane(commit: commit, commits: commits, file: active, nav: nav,
                     worktreeDirty: detail?.worktreeDirty == true)
            }
        }
        .navigationTitle(l10n.t(OrbitL10n.Projects.worktreeChangesTitled, [
            "title": .text(app.session(id: console.sessionID)?.title ?? l10n.t(OrbitL10n.Projects.worktreeUntitled)),
        ]))
        .navigationSubtitle(branch ?? "")
        .toolbar { toolbar(nav: nav, showsMode: active.map { !Self.isBinary($0) } ?? false) }
        .focusedSceneValue(\.worktreeReview, WorktreeReviewCommands(
            previous: nav.previous.map { path in { openPath = path } },
            next: nav.next.map { path in { openPath = path } },
            mode: mode,
            setMode: { modeRaw = $0.rawValue }))
        .onAppear { openFirst(commits: commits, files: files) }
        .onChange(of: commits.map(\.sha)) { _, _ in openFirst(commits: commits, files: files) }
        .onChange(of: start?.nonce) { _, _ in
            // Asked for again from the bar: show what was picked there.
            opened = false
            openFirst(commits: commits, files: files)
        }
        .onChange(of: order) { _, order in
            // The list moved under the shown file (a heartbeat, a commit): show the first file again.
            if let openPath, !order.contains(openPath) { self.openPath = order.first }
            if openPath == nil { self.openPath = order.first }
        }
        .onChange(of: openPath) { _, path in
            guard let path else { return }
            for folder in WorktreeDiff.folders(toReveal: path, in: tree) { shut[folder] = false }
        }
        // This window keeps the detail fresh itself: the console's own poll runs only while the main window shows
        // this session.
        .task { await console.worktree.startPolling() }
        // Re-run when a heartbeat changes the file summary while the window stays open. The model's generation
        // fence cancels stale polling and lets the newest file set own the refresh.
        .task(id: files) { await console.worktree.loadDiff() }
    }

    // MARK: opening

    private func openFirst(commits: [BranchCommit], files: [SessionChangedFile]) {
        guard !opened, console.worktree.detail != nil else { return }
        opened = true
        let start = ReviewWindows.shared.worktreeStarts[console.sessionID]
        if start?.allChanges == true {
            openAll(files)
        } else if let sha = start?.commitSha, let picked = commits.first(where: { $0.sha == sha }) {
            open(commit: picked)
        } else if let first = commits.first {
            open(commit: first)
        } else {
            openAll(files)
        }
    }

    private func open(commit: BranchCommit) {
        openCommit = commit.sha
        openPath = WorktreeDiff.firstFile(commit.changedFiles)
    }

    private func openAll(_ files: [SessionChangedFile]) {
        openCommit = nil
        openPath = WorktreeDiff.firstViewableFile(files)
    }

    private func branch(_ detail: SessionDetail?) -> String? {
        detail?.projectMembership?.role == .coordinator
            ? (detail?.projectIntegrationRef ?? detail?.branch)
            : detail?.branch
    }

    private var mode: WorktreeDiff.Mode { WorktreeDiff.Mode(rawValue: modeRaw) ?? .default }

    private static func isBinary(_ file: SessionChangedFile) -> Bool { file.additions < 0 || file.deletions < 0 }

    // MARK: columns

    /// All changes, then the branch's commits, newest first. The branch name sits at the foot: select it to copy.
    private func changesColumn(commits: [BranchCommit], files: [SessionChangedFile], branch: String?) -> some View {
        let pick = Binding<Pick?>(
            get: { openCommit.map(Pick.commit) ?? .all },
            set: { picked in
                switch picked {
                case .commit(let sha): if let c = commits.first(where: { $0.sha == sha }) { open(commit: c) }
                case .all: openAll(files)
                case nil: break
                }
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
                Section(commits.count >= WorktreeBarLogic.commitsMax
                        ? l10n.t(OrbitL10n.Projects.branchCommitsTab, ["count": .text("\(WorktreeBarLogic.commitsMax)+")])
                        : l10n.t(OrbitL10n.Projects.branchCommitsHeader)) {
                    ForEach(commits) { c in
                        BranchCommitRow(commit: c).tag(Pick.commit(c.sha))
                    }
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let branch {
                VStack(spacing: 0) {
                    Divider()
                    BranchLabelView(branch: branch)
                        .font(.orbitMono).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.middle)
                        .textSelection(.enabled)
                        .contextMenu {
                            Button(l10n.t(OrbitL10n.Projects.worktreeCopyBranchNameMenu)) { PlatformPasteboard.copyString(branch) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 14).padding(.vertical, 8)
                }
            }
        }
    }

    /// The picked change's files as a folder outline; a folder of binaries alone starts shut.
    private func filesColumn(tree: [WorktreeDiff.TreeNode], count: Int) -> some View {
        List(selection: $openPath) {
            Section(WorktreeBarLogic.fileCountLabel(count, l10n: l10n)) {
                treeRows(tree)
            }
        }
    }

    private func isShut(_ folder: WorktreeDiff.Folder) -> Bool { shut[folder.path] ?? folder.binaryOnly }

    private func treeRows(_ nodes: [WorktreeDiff.TreeNode]) -> AnyView {
        AnyView(ForEach(nodes) { node in
            switch node {
            case .folder(let folder):
                DisclosureGroup(isExpanded: Binding(get: { !isShut(folder) }, set: { shut[folder.path] = !$0 })) {
                    treeRows(folder.children)
                } label: {
                    FolderRowLabel(folder: folder).help(folder.path)
                }
            case .file(let file):
                TreeFileRowLabel(file: file).help(file.path).tag(file.path)
            }
        })
    }

    // MARK: toolbar

    @ToolbarContentBuilder
    private func toolbar(nav: WorktreeDiff.Navigation, showsMode: Bool) -> some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            ControlGroup {
                Button { if let p = nav.previous { openPath = p } } label: {
                    Label(l10n.t(OrbitL10n.Macos.previousFile), systemImage: "chevron.up")
                }
                    .disabled(nav.previous == nil)
                    .help(l10n.t(OrbitL10n.Macos.previousFile) + " (⌥⌘↑)")
                Button { if let p = nav.next { openPath = p } } label: {
                    Label(l10n.t(OrbitL10n.Macos.nextFile), systemImage: "chevron.down")
                }
                    .disabled(nav.next == nil)
                    .help(l10n.t(OrbitL10n.Macos.nextFile) + " (⌥⌘↓)")
            }
            Picker(l10n.t(OrbitL10n.Projects.worktreeDiffModePicker), selection: Binding(get: { mode }, set: { modeRaw = $0.rawValue })) {
                ForEach(WorktreeDiff.Mode.allCases, id: \.self) { Text($0.label(l10n: l10n)).tag($0) }
            }
            .pickerStyle(.segmented)
            .disabled(!showsMode)
            .help(l10n.t(OrbitL10n.Projects.worktreeDiffModeHelp))
        }
    }

    // MARK: pane

    @ViewBuilder
    private func pane(commit: BranchCommit?, commits: [BranchCommit], file: SessionChangedFile?,
                      nav: WorktreeDiff.Navigation, worktreeDirty: Bool) -> some View {
        VStack(spacing: 0) {
            if let commit {
                ReviewCommitHead(commit: commit, mixed: file.map {
                    WorktreeDiff.showsMoreThanCommit(commit, among: commits, path: $0.path, worktreeDirty: worktreeDirty)
                } ?? false)
                Divider()
            }
            if let file {
                let binary = Self.isBinary(file)
                paneHead(file, position: nav.position, binary: binary)
                Divider()
                if binary {
                    WorktreeFilePreview(worktree: console.worktree, file: file).id(file.path)
                } else {
                    diffBody(file)
                }
            } else {
                placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffSelect))
            }
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func paneHead(_ file: SessionChangedFile, position: String, binary: Bool) -> some View {
        HStack(spacing: 12) {
            Text(file.path)
                .font(.orbitCodeBlock)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(2).truncationMode(.middle)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            if !binary {
                HStack(spacing: 8) {
                    Text("+\(file.additions)").foregroundStyle(ReviewColors.success)
                    Text("−\(file.deletions)").foregroundStyle(ReviewColors.error)
                }
                .font(.orbitCodeBlock)
            }
            if !position.isEmpty {
                Text(WorktreeDiff.positionLabel(position, l10n: l10n))
                    .font(.orbitBadge).monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text4)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
    }

    @ViewBuilder
    private func diffBody(_ file: SessionChangedFile) -> some View {
        let patch = console.worktree.diff.first { $0.path == file.path }
        if let text = patch?.patch, !text.isEmpty {
            ReviewDiffView(patch: text, path: file.path, mode: mode).id(file.path)
        } else if patch?.truncated == true {
            placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffTooLarge))
        } else if console.worktree.diffLoading {
            placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffLoading))
        } else if console.worktree.diffRefreshing {
            placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffRefreshing))
        } else {
            placeholder(l10n.t(OrbitL10n.Sessions.consoleDiffNone))
        }
    }

    private func placeholder(_ s: String) -> some View {
        Text(s).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - View menu

/// What the View menu's Previous / Next File and Unified / Split act on: the Worktree changes window in front.
struct WorktreeReviewCommands {
    var previous: (() -> Void)?
    var next: (() -> Void)?
    var mode: WorktreeDiff.Mode
    var setMode: (WorktreeDiff.Mode) -> Void
}

private struct WorktreeReviewCommandsKey: FocusedValueKey {
    typealias Value = WorktreeReviewCommands
}

extension FocusedValues {
    var worktreeReview: WorktreeReviewCommands? {
        get { self[WorktreeReviewCommandsKey.self] }
        set { self[WorktreeReviewCommandsKey.self] = newValue }
    }
}

/// The View menu's file and diff-view commands, enabled while a Worktree changes window is in front.
struct WorktreeReviewMenuCommands: Commands {
    let l10n: OrbitL10n
    @FocusedValue(\.worktreeReview) private var review

    var body: some Commands {
        CommandGroup(after: .toolbar) {
            Divider()
            Button(l10n.t(OrbitL10n.Macos.previousFile)) { review?.previous?() }
                .keyboardShortcut(.upArrow, modifiers: [.command, .option])
                .disabled(review?.previous == nil)
            Button(l10n.t(OrbitL10n.Macos.nextFile)) { review?.next?() }
                .keyboardShortcut(.downArrow, modifiers: [.command, .option])
                .disabled(review?.next == nil)
            Divider()
            Button(l10n.t(OrbitL10n.Macos.unifiedDiff)) { review?.setMode(.unified) }
                .keyboardShortcut("1", modifiers: [.command, .option])
                .disabled(review == nil)
            Button(l10n.t(OrbitL10n.Macos.splitDiff)) { review?.setMode(.split) }
                .keyboardShortcut("2", modifiers: [.command, .option])
                .disabled(review == nil)
        }
    }
}

// MARK: - colours

/// The web drawer's diff colours (index.css `--success-bg`, `--error-bg`, `--bg-subtle`, `--success`, `--error`)
/// and highlight.js github / its dark recolour for the code tokens.
private enum ReviewColors {
    static func rgb(_ v: UInt32, _ a: Double = 1) -> Color {
        Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255,
              opacity: a)
    }
    static let addBg = Color(light: rgb(0xE8F6EC), dark: rgb(0x2EA121, 0.18))
    static let delBg = Color(light: rgb(0xFDECEB), dark: rgb(0xF54A45, 0.16))
    static let subtle = Color(light: rgb(0xFAFBFC), dark: rgb(0x252528))
    static let success = Color(light: rgb(0x1A7F37), dark: rgb(0x4AC26B))
    static let error = Color(light: rgb(0xCF3B35), dark: rgb(0xF0837B))

    static func token(_ token: DiffSyntax.Token) -> Color {
        switch token {
        case .keyword: return Color(light: rgb(0xD73A49), dark: rgb(0xFF7B72))
        case .literal: return Color(light: rgb(0x005CC5), dark: rgb(0xFF7B72))
        case .number: return Color(light: rgb(0x005CC5), dark: rgb(0x79C0FF))
        case .string: return Color(light: rgb(0x032F62), dark: rgb(0xA5D6FF))
        case .comment: return Color(light: rgb(0x6A737D), dark: rgb(0x8B949E))
        case .function: return Color(light: rgb(0x6F42C1), dark: rgb(0xD2A8FF))
        }
    }
}

// MARK: - list rows

private struct FolderRowLabel: View {
    let folder: WorktreeDiff.Folder
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 6) {
            Text(folder.name + "/").lineLimit(1).truncationMode(.middle).foregroundStyle(OrbitTokens.Palette.text2)
            Spacer(minLength: 4)
            Text("\(folder.fileCount)").foregroundStyle(OrbitTokens.Palette.text4)
            if folder.binaryOnly {
                Text(l10n.t(OrbitL10n.Sessions.consoleDiffBinary)).foregroundStyle(OrbitTokens.Palette.text3)
            } else {
                Text("+\(folder.add)").foregroundStyle(ReviewColors.success)
                Text("−\(folder.del)").foregroundStyle(ReviewColors.error)
            }
        }
        .font(.orbitMonoCompact)
    }
}

private struct TreeFileRowLabel: View {
    let file: SessionChangedFile
    @Environment(\.l10n) private var l10n

    var body: some View {
        let status = (file.status.isEmpty ? "M" : String(file.status.prefix(1))).uppercased()
        HStack(spacing: 8) {
            Text(status).font(.orbitMonoFine.weight(.bold))
                .foregroundStyle(Self.color(status)).frame(width: 16)
            Text((file.path as NSString).lastPathComponent)
                .lineLimit(1).truncationMode(.middle)
                .foregroundStyle(OrbitTokens.Palette.text1)
            Spacer(minLength: 4)
            if file.additions < 0 || file.deletions < 0 {
                Text(l10n.t(OrbitL10n.Sessions.consoleDiffBinary)).foregroundStyle(OrbitTokens.Palette.text3)
            } else {
                Text("+\(file.additions)").foregroundStyle(ReviewColors.success)
                Text("−\(file.deletions)").foregroundStyle(ReviewColors.error)
            }
        }
        .font(.orbitMonoCompact)
    }

    static func color(_ status: String) -> Color {
        switch status {
        case "A": return ReviewColors.success
        case "D": return ReviewColors.error
        case "R": return OrbitTokens.Palette.brand
        default: return OrbitTokens.Palette.warningSolid
        }
    }
}

// MARK: - commit head

/// Over a commit's diff: its message first, the why, then what the diff below shows (web `CommitHead`).
private struct ReviewCommitHead: View {
    let commit: BranchCommit
    let mixed: Bool
    @State private var contentHeight: CGFloat = 0
    @Environment(\.l10n) private var l10n

    var body: some View {
        // At most 40% of a tall sheet in the web; here a fixed cap, scrolling past it.
        ScrollView {
            content
                .background(GeometryReader { g in Color.clear.preference(key: HeadHeight.self, value: g.size.height) })
        }
        .frame(height: min(max(contentHeight, 1), 220))
        .onPreferenceChange(HeadHeight.self) { contentHeight = $0 }
    }

    private var content: some View {
        let stat = WorktreeBarLogic.commitStat(commit)
        return VStack(alignment: .leading, spacing: 0) {
            Text(WorktreeBarLogic.subject(commit, l10n: l10n))
                .font(.orbitGlyph.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
                .textSelection(.enabled)
                .padding(.bottom, 4)
            HStack(spacing: 6) {
                Text(WorktreeBarLogic.shortSha(commit.sha)).font(.orbitMonoFine)
                if let ago = RelativeTime.ago(commit.committedAt) { Text("· \(ago)") }
                Text("+\(stat.add)").foregroundStyle(ReviewColors.success).font(.orbitMonoCompact)
                Text("−\(stat.del)").foregroundStyle(ReviewColors.error).font(.orbitMonoCompact)
                Text("· " + WorktreeBarLogic.fileCountLabel(commit.files.count, l10n: l10n))
                if let saved = WorktreeBarLogic.savedByLabel(commit.savedBy, l10n: l10n) {
                    Text(saved)
                        .font(.orbitBadge)
                        .padding(.horizontal, 5)
                        .background(OrbitTokens.Palette.bgHover, in: RoundedRectangle(cornerRadius: 4))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
            .font(.orbitLabel)
            .foregroundStyle(OrbitTokens.Palette.text3)
            if let body = commit.body, !body.isEmpty {
                Text(body)
                    .font(.orbitSubtext).lineSpacing(3)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .textSelection(.enabled)
                    .padding(.top, 8)
            }
            if mixed {
                Text(WorktreeDiff.showsMoreThanCommitNote(l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 8)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 10)
    }

    private struct HeadHeight: PreferenceKey {
        static let defaultValue: CGFloat = 0
        static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
    }
}

// MARK: - diff

/// One file's diff, unified or side by side, each hunk's header pinned while its lines scroll under it.
private struct ReviewDiffView: View {
    let patch: String
    let path: String
    let mode: WorktreeDiff.Mode
    /// A long file shows its first rows until asked for the rest (web `DIFF_ROW_CAP`).
    @State private var expanded = false
    @Environment(\.l10n) private var l10n

    /// A row as drawn in the current view: a hunk's header, a unified line, or a side-by-side pair.
    private enum Drawn {
        case hunk(String)
        case line(WorktreeDiff.Line)
        case pair(WorktreeDiff.Cell?, WorktreeDiff.Cell?)
    }

    private struct Hunk: Identifiable {
        let id: Int
        let header: String?
        var rows: [Drawn] = []
    }

    var body: some View {
        let parsed = WorktreeDiff.parse(patch)
        let drawn: [Drawn] = mode == .split
            ? WorktreeDiff.splitRows(parsed).map { row in
                switch row {
                case .hunk(let text): return .hunk(text)
                case .pair(let left, let right): return .pair(left, right)
                }
            }
            : parsed.map { row in
                switch row {
                case .hunk(let text): return .hunk(text)
                case .line(let line): return .line(line)
                }
            }
        let capped = !expanded && drawn.count > WorktreeDiff.rowCap
        let lang = DiffSyntax.language(forPath: path)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                ForEach(Self.hunks(capped ? Array(drawn.prefix(WorktreeDiff.rowCap)) : drawn)) { hunk in
                    Section {
                        ForEach(Array(hunk.rows.enumerated()), id: \.offset) { _, row in
                            switch row {
                            case .line(let line): UnifiedRowView(line: line, lang: lang)
                            case .pair(let left, let right): SplitRowView(left: left, right: right, lang: lang)
                            case .hunk: EmptyView()
                            }
                        }
                    } header: {
                        if let header = hunk.header { HunkHeaderView(text: header, split: mode == .split) }
                    }
                }
                if capped {
                    let more = drawn.count - WorktreeDiff.rowCap
                    Button(l10n.t(mode == .split ? OrbitL10n.Sessions.consoleDiffMoreRows : OrbitL10n.Projects.projectShowMoreLines,
                                  ["count": .text(String(more))])) { expanded = true }
                        .buttonStyle(.plain)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.brand)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                }
            }
            .font(.orbitCodeBlock)
            .textSelection(.enabled)
        }
    }

    private static func hunks(_ rows: [Drawn]) -> [Hunk] {
        var out: [Hunk] = []
        for row in rows {
            if case .hunk(let text) = row {
                out.append(Hunk(id: out.count, header: text))
            } else {
                if out.isEmpty { out.append(Hunk(id: 0, header: nil)) }
                out[out.count - 1].rows.append(row)
            }
        }
        return out
    }
}

private enum DiffCell {
    static let numberWidth: CGFloat = 46

    static func number(_ n: Int?) -> some View {
        Text(n.map(String.init) ?? "")
            .font(.orbitMonoFine)
            .foregroundStyle(OrbitTokens.Palette.text4)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(minWidth: numberWidth, maxHeight: .infinity, alignment: .topTrailing)
            .background(ReviewColors.subtle)
            .textSelection(.disabled)
    }

    static func sign(_ kind: WorktreeDiff.Kind) -> some View {
        Text(kind == .add ? "+" : kind == .del ? "-" : " ")
            .foregroundStyle(kind == .add ? ReviewColors.success : kind == .del ? ReviewColors.error : OrbitTokens.Palette.text3)
            .frame(width: 16)
            .textSelection(.disabled)
    }

    /// The line's code: token colours when the language is known, else the change's colour as the web does.
    static func code(_ text: String, kind: WorktreeDiff.Kind, lang: DiffSyntax.Language?) -> Text {
        let base: Color = lang == nil
            ? (kind == .add ? ReviewColors.success : kind == .del ? ReviewColors.error : OrbitTokens.Palette.text2)
            : (kind == .ctx ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
        guard let lang, !text.isEmpty else { return Text(text.isEmpty ? " " : text).foregroundColor(base) }
        var out = AttributedString()
        for seg in DiffSyntax.segments(text, lang) {
            var run = AttributedString(seg.text)
            run.foregroundColor = seg.token.map(ReviewColors.token) ?? base
            out += run
        }
        return Text(out)
    }

    static func background(_ kind: WorktreeDiff.Kind) -> Color {
        kind == .add ? ReviewColors.addBg : kind == .del ? ReviewColors.delBg : .clear
    }
}

private struct HunkHeaderView: View {
    let text: String
    let split: Bool

    var body: some View {
        HStack(spacing: 0) {
            if !split { Color.clear.frame(width: DiffCell.numberWidth * 2 + 16) }
            Text(text).italic().foregroundStyle(OrbitTokens.Palette.text4).lineLimit(1)
                .padding(.horizontal, split ? 8 : 0)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .background(ReviewColors.subtle)
    }
}

private struct UnifiedRowView: View {
    let line: WorktreeDiff.Line
    let lang: DiffSyntax.Language?

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            DiffCell.number(line.oldNo)
            DiffCell.number(line.newNo)
            DiffCell.sign(line.kind)
            DiffCell.code(line.text, kind: line.kind, lang: lang)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, 8)
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(DiffCell.background(line.kind))
    }
}

private struct SplitRowView: View {
    let left: WorktreeDiff.Cell?
    let right: WorktreeDiff.Cell?
    let lang: DiffSyntax.Language?

    var body: some View {
        HStack(spacing: 0) {
            side(left)
            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1)
            side(right)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func side(_ cell: WorktreeDiff.Cell?) -> some View {
        if let cell {
            HStack(alignment: .top, spacing: 0) {
                DiffCell.number(cell.no)
                DiffCell.sign(cell.kind)
                DiffCell.code(cell.text, kind: cell.kind, lang: lang)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(DiffCell.background(cell.kind))
        } else {
            ReviewColors.subtle.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
#endif

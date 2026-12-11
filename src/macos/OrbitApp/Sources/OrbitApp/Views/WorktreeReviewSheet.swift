#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's Worktree changes sheet, drawn as the web's review drawer (`SessionOutputs.tsx` `WorktreeDiffDrawer`):
/// a rail on the left — Commits / All changes, the branch's commits, the shown files as a folder tree — and on the
/// right the open commit's head, the file's head (‹ › position, path, +/−, Unified / Split) and its diff with line
/// numbers, change backgrounds and code colours. The rail's width and the diff's view are remembered, as on the web.
struct WorktreeReviewSheet: View {
    let console: ConsoleModel
    /// Specific commit picked from the expanded worktree bar; nil falls back to the newest commit.
    var initialCommitSha: String? = nil
    /// Opened from somewhere that names no commit (the main checkout's changed-files link, or
    /// "All changes" / "Uncommitted changes" in the expanded bar): the whole branch.
    var startOnAllChanges = false

    @Environment(\.dismiss) private var dismiss
    @AppStorage("wt-diff-mode") private var modeRaw = WorktreeDiff.Mode.default.rawValue
    /// 0 is the default width; a drag stores the new one, a double-click on the handle clears it.
    @AppStorage("wt-diff-list-width") private var storedListWidth: Double = 0
    @State private var dragFrom: CGFloat?
    @State private var dragWidth: CGFloat?
    /// The commit shown; nil is All changes.
    @State private var openCommit: String?
    @State private var openPath: String?
    @State private var opened = false
    /// Folder rows opened or shut by hand, by path; the rest follow `Folder.binaryOnly`.
    @State private var shut: [String: Bool] = [:]
    @State private var branchCopied = false

    static let listWidthDefault: CGFloat = 248
    static let listWidthMin: CGFloat = 160
    static let paneMin: CGFloat = 320

    /// Where the size the sheet was last dragged to is kept (the web keeps its drawer's width the same way).
    static let sizeKey = "wt-diff-sheet-size"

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

        VStack(spacing: 0) {
            header(detail)
            Divider()
            GeometryReader { geo in
                HStack(spacing: 0) {
                    rail(commits: commits, commit: commit, files: files, tree: tree, active: active?.path)
                        .frame(width: listWidth(in: geo.size.width))
                    resizer(total: geo.size.width)
                    pane(commit: commit, commits: commits, file: active, order: order,
                         worktreeDirty: detail?.worktreeDirty == true)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .frame(minWidth: WorktreeDiff.sheetMinimum.width, maxWidth: .infinity,
               minHeight: WorktreeDiff.sheetMinimum.height, maxHeight: .infinity)
        .background(SheetWindowSizing(
            remembered: UserDefaults.standard.string(forKey: Self.sizeKey).map { NSSizeFromString($0) },
            minimum: WorktreeDiff.sheetMinimum
        ) { size in
            UserDefaults.standard.set(NSStringFromSize(size), forKey: Self.sizeKey)
        })
        .background(OrbitTokens.Palette.bgBase)
        .onAppear { openFirst(commits: commits, files: files) }
        .onChange(of: commits.map(\.sha)) { _, _ in openFirst(commits: commits, files: files) }
        .onChange(of: order) { _, order in
            // The list moved under the shown file (a heartbeat, a commit): show the first file again.
            if let openPath, !order.contains(openPath) { self.openPath = order.first }
            if openPath == nil { self.openPath = order.first }
        }
        .onChange(of: openPath) { _, path in
            guard let path else { return }
            for folder in WorktreeDiff.folders(toReveal: path, in: tree) { shut[folder] = false }
        }
        // Re-run when a heartbeat changes the file summary while this sheet stays open. The model's
        // generation fence cancels stale polling and lets the newest file set own the refresh.
        .task(id: files) { await console.worktree.loadDiff() }
    }

    // MARK: opening

    private func openFirst(commits: [BranchCommit], files: [SessionChangedFile]) {
        guard !opened, console.worktree.detail != nil else { return }
        opened = true
        if startOnAllChanges {
            openAll(files)
        } else if let sha = initialCommitSha, let picked = commits.first(where: { $0.sha == sha }) {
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

    // MARK: header

    /// The web drawer's header: the title and branch, then its actions and the close × at the far end. No bottom bar.
    private func header(_ detail: SessionDetail?) -> some View {
        HStack(spacing: 10) {
            Text("Worktree changes").font(.headline)
            if let branch = branch(detail) {
                BranchLabelView(branch: branch).font(.orbitMono).foregroundStyle(OrbitTokens.Palette.text3)
            }
            Spacer(minLength: 0)
            if let branch = branch(detail) {
                HeaderButton(title: branchCopied ? "Copied" : "Copy branch",
                             systemImage: branchCopied ? "checkmark" : "doc.on.doc") { copyBranch(branch) }
                    .help("Copy branch name")
            }
            CloseButton { dismiss() }
        }
        .padding(.leading, 16)
        .padding(.trailing, 12)
        .padding(.vertical, 14)
    }

    private func branch(_ detail: SessionDetail?) -> String? {
        detail?.projectMembership?.role == .coordinator
            ? (detail?.projectIntegrationRef ?? detail?.branch)
            : detail?.branch
    }

    private func copyBranch(_ branch: String) {
        PlatformPasteboard.copyString(branch)
        branchCopied = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            branchCopied = false
        }
    }

    // MARK: rail

    private func listWidth(in total: CGFloat) -> CGFloat {
        let stored = CGFloat(storedListWidth)
        let wanted: CGFloat = dragWidth ?? (stored >= Self.listWidthMin ? stored : Self.listWidthDefault)
        return min(max(Self.listWidthMin, wanted), max(Self.listWidthMin, total - Self.paneMin))
    }

    /// The line between the rail and the diff: drag it to widen the rail, double-click to reset.
    private func resizer(total: CGFloat) -> some View {
        Rectangle()
            .fill(OrbitTokens.Palette.borderSubtle)
            .frame(width: 1)
            .padding(.horizontal, 3)
            .contentShape(Rectangle())
            .onHover { inside in if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() } }
            .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .onChanged { value in
                    let from = dragFrom ?? listWidth(in: total)
                    dragFrom = from
                    dragWidth = min(max(Self.listWidthMin, from + value.translation.width), total - Self.paneMin)
                }
                .onEnded { _ in
                    if let dragWidth { storedListWidth = Double(dragWidth.rounded()) }
                    dragFrom = nil
                    dragWidth = nil
                })
            .onTapGesture(count: 2) { storedListWidth = 0 }
            .help("Drag to resize · double-click to reset")
            .padding(.horizontal, -3)
    }

    private func rail(commits: [BranchCommit], commit: BranchCommit?, files: [SessionChangedFile],
                      tree: [WorktreeDiff.TreeNode], active: String?) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                if !commits.isEmpty {
                    MacSegmented(options: [.init(value: true, label: tabTitle(commits.count)),
                                           .init(value: false, label: "All changes \(files.count)")],
                                 selection: commit != nil, equalWidths: true) { commitsTab in
                        if commitsTab { open(commit: commits[0]) } else { openAll(files) }
                    }
                    .padding(.bottom, 6)
                }
                if let commit {
                    VStack(spacing: 0) {
                        ForEach(commits) { c in
                            ReviewRailRow(active: c.sha == commit.sha) { open(commit: c) } label: {
                                BranchCommitRow(commit: c)
                            }
                        }
                    }
                    .padding(.bottom, 6)
                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1).padding(.bottom, 6)
                }
                treeRows(tree, depth: 0, active: active)
            }
            .padding(8)
        }
    }

    private func tabTitle(_ n: Int) -> String {
        n >= WorktreeBarLogic.commitsMax ? "Commits \(WorktreeBarLogic.commitsMax)+" : "Commits \(n)"
    }

    private func isShut(_ folder: WorktreeDiff.Folder) -> Bool { shut[folder.path] ?? folder.binaryOnly }

    private func treeRows(_ nodes: [WorktreeDiff.TreeNode], depth: Int, active: String?) -> AnyView {
        AnyView(ForEach(nodes) { node in
            switch node {
            case .folder(let folder):
                ReviewRailRow(active: false) { shut[folder.path] = !isShut(folder) } label: {
                    FolderRowLabel(folder: folder, open: !isShut(folder))
                        .padding(.leading, CGFloat(depth) * 16)
                }
                .help(folder.path)
                if !isShut(folder) { treeRows(folder.children, depth: depth + 1, active: active) }
            case .file(let file):
                ReviewRailRow(active: file.path == active) { openPath = file.path } label: {
                    TreeFileRowLabel(file: file).padding(.leading, CGFloat(depth) * 16)
                }
                .help("View diff · \(file.path)")
            }
        })
    }

    // MARK: pane

    @ViewBuilder
    private func pane(commit: BranchCommit?, commits: [BranchCommit], file: SessionChangedFile?, order: [String],
                      worktreeDirty: Bool) -> some View {
        VStack(spacing: 0) {
            if let commit {
                ReviewCommitHead(commit: commit, mixed: file.map {
                    WorktreeDiff.showsMoreThanCommit(commit, among: commits, path: $0.path, worktreeDirty: worktreeDirty)
                } ?? false)
                Divider()
            }
            if let file {
                let nav = WorktreeDiff.navigation(order: order, active: file.path)
                let binary = file.additions < 0 || file.deletions < 0
                paneHead(file, nav: nav, binary: binary)
                Divider()
                if binary {
                    WorktreeFilePreview(worktree: console.worktree, file: file).id(file.path)
                } else {
                    diffBody(file)
                }
            } else {
                placeholder("Select a file to view its diff")
            }
        }
    }

    private func paneHead(_ file: SessionChangedFile, nav: WorktreeDiff.Navigation, binary: Bool) -> some View {
        HStack(spacing: 12) {
            HStack(spacing: 2) {
                NavArrow(symbol: "‹", help: "Previous file", target: nav.previous) { openPath = $0 }
                Text(nav.position)
                    .font(.orbitBadge).monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .frame(minWidth: 40)
                NavArrow(symbol: "›", help: "Next file", target: nav.next) { openPath = $0 }
            }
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
                MacSegmented(options: WorktreeDiff.Mode.allCases.map { .init(value: $0, label: $0.label) },
                             selection: mode) { modeRaw = $0.rawValue }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
    }

    private var mode: WorktreeDiff.Mode { WorktreeDiff.Mode(rawValue: modeRaw) ?? .default }

    @ViewBuilder
    private func diffBody(_ file: SessionChangedFile) -> some View {
        let patch = console.worktree.diff.first { $0.path == file.path }
        if let text = patch?.patch, !text.isEmpty {
            ReviewDiffView(patch: text, path: file.path, mode: mode).id(file.path)
        } else if patch?.truncated == true {
            placeholder("Diff too large to preview inline")
        } else if console.worktree.diffLoading {
            placeholder("Loading diff…")
        } else if console.worktree.diffRefreshing {
            placeholder("Refreshing diff…")
        } else {
            placeholder("No diff to preview")
        }
    }

    private func placeholder(_ s: String) -> some View {
        Text(s).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - window

/// A SwiftUI sheet's window is not resizable on its own: this makes it so, opens it at the size
/// `WorktreeDiff.sheetSize` gives inside the window it is attached to, holds it above `minimum`, and hands back the
/// size each time a drag of its edge ends.
private struct SheetWindowSizing: NSViewRepresentable {
    let remembered: CGSize?
    let minimum: CGSize
    let remember: (CGSize) -> Void

    func makeNSView(context: Context) -> NSView { SizingView(remembered: remembered, minimum: minimum, remember: remember) }
    func updateNSView(_ nsView: NSView, context: Context) {}

    final class SizingView: NSView {
        private let remembered: CGSize?
        private let minimum: CGSize
        private let remember: (CGSize) -> Void
        private var sized = false
        private var observers: [NSObjectProtocol] = []

        init(remembered: CGSize?, minimum: CGSize, remember: @escaping (CGSize) -> Void) {
            self.remembered = remembered
            self.minimum = minimum
            self.remember = remember
            super.init(frame: .zero)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observers.forEach { NotificationCenter.default.removeObserver($0) }
            observers = []
            guard let window else { return }
            window.styleMask.insert(.resizable)
            if !sized {
                sized = true
                // SwiftUI sizes the sheet's window itself once it has laid out (at the minimum width) and only then
                // attaches it to its parent, so this waits for that pass instead of being undone by it.
                let (remembered, minimum) = (remembered, minimum)
                DispatchQueue.main.async { [weak window] in
                    guard let window else { return }
                    let room = (window.sheetParent ?? NSApp.mainWindow)?.contentLayoutRect.size
                    window.contentMinSize = minimum
                    window.setContentSize(WorktreeDiff.sheetSize(room: room, remembered: remembered))
                }
            }
            let (minimum, remember) = (minimum, remember)
            let center = NotificationCenter.default
            // SwiftUI resets the window's minimum as it lays out, so it is set again as each drag of an edge starts.
            observers.append(center.addObserver(forName: NSWindow.willStartLiveResizeNotification,
                                                object: window, queue: .main) { [weak window] _ in
                window?.contentMinSize = minimum
            })
            observers.append(center.addObserver(forName: NSWindow.didEndLiveResizeNotification,
                                                object: window, queue: .main) { [weak window] _ in
                if let size = window?.contentView?.frame.size { remember(size) }
            })
        }

        deinit {
            observers.forEach { NotificationCenter.default.removeObserver($0) }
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

// MARK: - rail rows

/// A rail row: hover and the shown one tinted, as the web's `.session-file-btn` and `.wt-commit-row`.
private struct ReviewRailRow<Label: View>: View {
    let active: Bool
    let action: () -> Void
    @ViewBuilder let label: () -> Label
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            label()
                .padding(.horizontal, 6).padding(.vertical, 3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(fill, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private var fill: Color {
        active ? OrbitTokens.Palette.brandTint : (hovering ? OrbitTokens.Palette.bgHover : .clear)
    }
}

private struct FolderRowLabel: View {
    let folder: WorktreeDiff.Folder
    let open: Bool

    var body: some View {
        HStack(spacing: 6) {
            Text(open ? "▾" : "▸").font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3).frame(width: 10)
            Text(folder.name + "/").lineLimit(1).truncationMode(.middle).foregroundStyle(OrbitTokens.Palette.text2)
            Spacer(minLength: 4)
            Text("\(folder.fileCount)").foregroundStyle(OrbitTokens.Palette.text4)
            if folder.binaryOnly {
                Text("binary").foregroundStyle(OrbitTokens.Palette.text3)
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
                Text("binary").foregroundStyle(OrbitTokens.Palette.text3)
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

/// The web drawer's header action (`.wt-diff-max-btn`): a small outlined button.
private struct HeaderButton: View {
    let title: String
    let systemImage: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .font(.orbitLabel)
                .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(hovering ? OrbitTokens.Palette.bgHover : .clear, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(OrbitTokens.Palette.borderSubtle))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// The drawer's close × (`.orbit-overlay-close`): 24 points, quiet until hovered; Esc presses it.
private struct CloseButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.orbitSubtext.weight(.medium))
                .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                .frame(width: 24, height: 24)
                .background(hovering ? OrbitTokens.Palette.bgHover : .clear, in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(.cancelAction)
        .onHover { hovering = $0 }
        .help("Close")
        .accessibilityLabel("Close")
    }
}

private struct NavArrow: View {
    let symbol: String
    let help: String
    let target: String?
    let go: (String) -> Void
    @State private var hovering = false

    var body: some View {
        Button { if let target { go(target) } } label: {
            Text(symbol).font(.orbitGlyph)
                .foregroundStyle(hovering && target != nil ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                .frame(width: 22, height: 22)
                .background(hovering && target != nil ? OrbitTokens.Palette.bgHover : .clear,
                            in: RoundedRectangle(cornerRadius: 5))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(target == nil)
        .opacity(target == nil ? 0.3 : 1)
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(help)
    }
}

// MARK: - commit head

/// Over a commit's diff: its message first, the why, then what the diff below shows (web `CommitHead`).
private struct ReviewCommitHead: View {
    let commit: BranchCommit
    let mixed: Bool
    @State private var contentHeight: CGFloat = 0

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
            Text(commit.subject.isEmpty ? "(no message)" : commit.subject)
                .font(.orbitGlyph.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
                .textSelection(.enabled)
                .padding(.bottom, 4)
            HStack(spacing: 6) {
                Text(WorktreeBarLogic.shortSha(commit.sha)).font(.orbitMonoFine)
                if let ago = RelativeTime.ago(commit.committedAt) { Text("· \(ago)") }
                Text("+\(stat.add)").foregroundStyle(ReviewColors.success).font(.orbitMonoCompact)
                Text("−\(stat.del)").foregroundStyle(ReviewColors.error).font(.orbitMonoCompact)
                Text("· \(commit.files.count) \(commit.files.count == 1 ? "file" : "files")")
                if let saved = WorktreeBarLogic.savedByLabel(commit.savedBy) {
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
                Text(WorktreeDiff.showsMoreThanCommitNote)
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
                    Button(mode == .split ? "Show \(more) more rows" : "Show \(more) more lines") { expanded = true }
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

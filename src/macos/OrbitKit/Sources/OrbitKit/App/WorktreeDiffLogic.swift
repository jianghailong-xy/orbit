import Foundation

/// The review sheet's diff, as the web drawer draws it (`SessionOutputs.tsx`: `parseUnifiedDiff`, `toSplitRows`,
/// `buildFileTree`, `treeFiles`): a patch read into rows with real line numbers, the same rows paired side by side,
/// the changed files as a folder tree, and the ‹ › order through them. The Mac's sheet only renders these.
public enum WorktreeDiff {
    public enum Kind: Equatable, Sendable { case add, del, ctx }

    public struct Line: Equatable, Sendable {
        public let kind: Kind
        public let text: String
        public let oldNo: Int?
        public let newNo: Int?
        public init(kind: Kind, text: String, oldNo: Int?, newNo: Int?) {
            self.kind = kind
            self.text = text
            self.oldNo = oldNo
            self.newNo = newNo
        }
    }

    public enum Row: Equatable, Sendable {
        case hunk(String)
        case line(Line)
    }

    /// At most this many rows of one file are drawn up front; the rest wait behind "Show N more lines" (web `DIFF_ROW_CAP`).
    public static let rowCap = 600

    /// One file's unified diff as rows, numbered from each `@@ -old +new @@` header. Git's file-header lines are
    /// dropped and only hunks and their lines remain.
    public static func parse(_ patch: String) -> [Row] {
        var rows: [Row] = []
        var oldNo = 0
        var newNo = 0
        for raw in patch.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(raw)
            if line.isEmpty { continue } // the trailing newline; a blank context line is " "
            if line.hasPrefix("@@") {
                if let (old, new) = hunkStarts(line) {
                    oldNo = old
                    newNo = new
                }
                rows.append(.hunk(line))
                continue
            }
            if headerPrefixes.contains(where: { line.hasPrefix($0) }) { continue }
            if line.hasPrefix("+") {
                rows.append(.line(Line(kind: .add, text: String(line.dropFirst()), oldNo: nil, newNo: newNo)))
                newNo += 1
            } else if line.hasPrefix("-") {
                rows.append(.line(Line(kind: .del, text: String(line.dropFirst()), oldNo: oldNo, newNo: nil)))
                oldNo += 1
            } else {
                let text = line.hasPrefix(" ") ? String(line.dropFirst()) : line
                rows.append(.line(Line(kind: .ctx, text: text, oldNo: oldNo, newNo: newNo)))
                oldNo += 1
                newNo += 1
            }
        }
        return rows
    }

    private static let headerPrefixes = ["diff --git", "index ", "--- ", "+++ ", "new file", "deleted file",
                                         "old mode", "new mode", "similarity ", "rename ", "\\"]

    /// The two start lines of `@@ -12,7 +12,9 @@`.
    static func hunkStarts(_ header: String) -> (Int, Int)? {
        func number(after marker: String, in s: Substring) -> (Int, Substring)? {
            guard let r = s.range(of: marker) else { return nil }
            let digits = s[r.upperBound...].prefix { $0.isNumber }
            guard let n = Int(digits) else { return nil }
            return (n, s[r.upperBound...].dropFirst(digits.count))
        }
        guard let old = number(after: "@@ -", in: header[...]),
              let new = number(after: " +", in: old.1) else { return nil }
        return (old.0, new.0)
    }

    // MARK: split

    public struct Cell: Equatable, Sendable {
        public let kind: Kind
        public let text: String
        public let no: Int?
    }

    public enum SplitRow: Equatable, Sendable {
        case hunk(String)
        /// A side is nil where the other side's change has nothing opposite it.
        case pair(left: Cell?, right: Cell?)
    }

    /// The rows side by side: context mirrored on both sides, and a run of deletions and additions zipped row by
    /// row (deletion left, addition right) so a changed line reads old against new.
    public static func splitRows(_ rows: [Row]) -> [SplitRow] {
        var out: [SplitRow] = []
        var dels: [Line] = []
        var adds: [Line] = []
        func flush() {
            for i in 0..<max(dels.count, adds.count) {
                let d = i < dels.count ? dels[i] : nil
                let a = i < adds.count ? adds[i] : nil
                out.append(.pair(left: d.map { Cell(kind: .del, text: $0.text, no: $0.oldNo) },
                                 right: a.map { Cell(kind: .add, text: $0.text, no: $0.newNo) }))
            }
            dels = []
            adds = []
        }
        for row in rows {
            switch row {
            case .hunk(let text):
                flush()
                out.append(.hunk(text))
            case .line(let line):
                switch line.kind {
                case .del: dels.append(line)
                case .add: adds.append(line)
                case .ctx:
                    flush()
                    out.append(.pair(left: Cell(kind: .ctx, text: line.text, no: line.oldNo),
                                     right: Cell(kind: .ctx, text: line.text, no: line.newNo)))
                }
            }
        }
        flush()
        return out
    }

    /// Unified or side by side; the web opens on split and remembers the choice.
    public enum Mode: String, CaseIterable, Sendable {
        case unified, split
        public static let `default` = Mode.split
        public var label: String { self == .unified ? "Unified" : "Split" }
    }

    // MARK: file tree

    public struct Folder: Equatable, Sendable {
        /// The row's name: a chain of folders holding only one folder is one row ("src/serve").
        public let name: String
        /// The full path, which keys the folder's open or shut state.
        public let path: String
        public let children: [TreeNode]
        public let add: Int
        public let del: Int
        public let fileCount: Int
        /// Only binary files under it (build output): it starts shut.
        public let binaryOnly: Bool
    }

    public enum TreeNode: Equatable, Sendable, Identifiable {
        case folder(Folder)
        case file(SessionChangedFile)
        public var id: String {
            switch self {
            case .folder(let f): return "d:" + f.path
            case .file(let f): return "f:" + f.path
            }
        }
    }

    /// The files as folders then files, each level sorted by name.
    public static func tree(_ files: [SessionChangedFile]) -> [TreeNode] {
        final class Raw {
            var dirs: [String: Raw] = [:]
            var files: [SessionChangedFile] = []
        }
        let root = Raw()
        for file in files {
            var segments = file.path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
            segments.removeLast()
            var cur = root
            for seg in segments {
                let next = cur.dirs[seg] ?? Raw()
                cur.dirs[seg] = next
                cur = next
            }
            cur.files.append(file)
        }
        func convert(_ raw: Raw, _ prefix: String) -> [TreeNode] {
            var nodes: [TreeNode] = []
            for dirName in raw.dirs.keys.sorted(by: ascending) {
                var name = dirName
                var node = raw.dirs[dirName]!
                var path = prefix + dirName
                while node.files.isEmpty, node.dirs.count == 1, case let (childName, child)? = node.dirs.first {
                    name += "/" + childName
                    path += "/" + childName
                    node = child
                }
                let children = convert(node, path + "/")
                var add = 0, del = 0, count = 0
                var binaryOnly = true
                for child in children {
                    switch child {
                    case .file(let f):
                        count += 1
                        add += max(0, f.additions)
                        del += max(0, f.deletions)
                        if f.additions >= 0 && f.deletions >= 0 { binaryOnly = false }
                    case .folder(let d):
                        count += d.fileCount
                        add += d.add
                        del += d.del
                        if !d.binaryOnly { binaryOnly = false }
                    }
                }
                nodes.append(.folder(Folder(name: name, path: path, children: children, add: add, del: del,
                                            fileCount: count, binaryOnly: binaryOnly)))
            }
            for file in raw.files.sorted(by: { ascending($0.path, $1.path) }) {
                nodes.append(.file(file))
            }
            return nodes
        }
        return convert(root, "")
    }

    private static func ascending(_ a: String, _ b: String) -> Bool {
        let order = a.compare(b, options: .caseInsensitive)
        return order == .orderedSame ? a < b : order == .orderedAscending
    }

    /// The files in the order the tree lists them, which ‹ › follows.
    public static func treeOrder(_ nodes: [TreeNode]) -> [SessionChangedFile] {
        nodes.flatMap { node -> [SessionChangedFile] in
            switch node {
            case .file(let f): return [f]
            case .folder(let d): return treeOrder(d.children)
            }
        }
    }

    /// The folders to open so the shown file can be seen: every folder row on its path.
    public static func folders(toReveal path: String, in nodes: [TreeNode]) -> [String] {
        for node in nodes {
            guard case .folder(let d) = node, path.hasPrefix(d.path + "/") else { continue }
            return [d.path] + folders(toReveal: path, in: d.children)
        }
        return []
    }

    public struct Navigation: Equatable, Sendable {
        public let previous: String?
        public let next: String?
        /// "3/17", empty when the shown file is not in the list.
        public let position: String
    }

    public static func navigation(order: [String], active: String?) -> Navigation {
        guard let active, let i = order.firstIndex(of: active) else {
            return Navigation(previous: nil, next: nil, position: "")
        }
        return Navigation(previous: i > 0 ? order[i - 1] : nil,
                          next: i + 1 < order.count ? order[i + 1] : nil,
                          position: "\(i + 1)/\(order.count)")
    }

    /// The file shown when a commit is opened: the first in the tree's order.
    public static func firstFile(_ files: [SessionChangedFile]) -> String? {
        treeOrder(tree(files)).first?.path
    }

    /// The file shown when All changes is opened: the first with a text diff, else the first (web `firstFile`).
    public static func firstViewableFile(_ files: [SessionChangedFile]) -> String? {
        let order = treeOrder(tree(files))
        return (order.first { $0.additions >= 0 && $0.deletions >= 0 } ?? order.first)?.path
    }

    /// Whether one commit's file diff holds more than that commit: patches are per branch, so a file another
    /// commit also changes, or any file while the worktree holds uncommitted work, shows its whole change.
    public static func showsMoreThanCommit(_ commit: BranchCommit, among commits: [BranchCommit], path: String,
                                           worktreeDirty: Bool) -> Bool {
        worktreeDirty || commits.contains { $0.sha != commit.sha && $0.files.contains { $0.path == path } }
    }

    // MARK: sheet size

    /// The Mac sheet's smallest size: the rail at its default width beside a diff pane that still reads.
    public static let sheetMinimum = CGSize(width: 900, height: 560)
    /// Its first size: smaller than the window it opens over, so the session stays in view around it.
    public static let sheetDefault = CGSize(width: 1200, height: 820)

    /// The size the sheet opens at: the size the person last gave it, else the default, held inside the window it
    /// opens over (90% of it for the default, 95% for a remembered size) and never below the minimum.
    public static func sheetSize(room: CGSize?, remembered: CGSize?) -> CGSize {
        let kept = remembered.flatMap { $0.width >= sheetMinimum.width && $0.height >= sheetMinimum.height ? $0 : nil }
        let wanted = kept ?? sheetDefault
        guard let room else { return wanted }
        let share: CGFloat = kept == nil ? 0.9 : 0.95
        return CGSize(width: max(sheetMinimum.width, min(wanted.width, room.width * share)),
                      height: max(sheetMinimum.height, min(wanted.height, room.height * share)))
    }

    /// Under a commit's head when `showsMoreThanCommit` holds (web `CommitHead`).
    public static let showsMoreThanCommitNote =
        "This file has other changes on the branch too, so its diff below is the file’s whole change, not this commit’s alone."
}

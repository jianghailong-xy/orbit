import Foundation
import XCTest
@testable import OrbitKit

/// The Mac review sheet's diff reads a patch, pairs it side by side, lists files as a tree and colours code as the
/// web drawer does (`SessionOutputs.tsx`).
final class WorktreeDiffTests: XCTestCase {
    private let patch = """
    diff --git a/src/a.ts b/src/a.ts
    index 1111111..2222222 100644
    --- a/src/a.ts
    +++ b/src/a.ts
    @@ -10,4 +10,5 @@ function lanes() {
     const a = 1
    -const b = 2
    -const c = 3
    +const b = 20
     return a
    +// done
    \\ No newline at end of file

    """

    private func f(_ path: String, _ add: Int = 1, _ del: Int = 0) -> SessionChangedFile {
        SessionChangedFile(path: path, additions: add, deletions: del, status: "M")
    }

    // MARK: parse

    func testAPatchReadsAsHunksAndLinesNumberedFromTheirHeader() {
        let rows = WorktreeDiff.parse(patch)
        XCTAssertEqual(rows, [
            .hunk("@@ -10,4 +10,5 @@ function lanes() {"),
            .line(.init(kind: .ctx, text: "const a = 1", oldNo: 10, newNo: 10)),
            .line(.init(kind: .del, text: "const b = 2", oldNo: 11, newNo: nil)),
            .line(.init(kind: .del, text: "const c = 3", oldNo: 12, newNo: nil)),
            .line(.init(kind: .add, text: "const b = 20", oldNo: nil, newNo: 11)),
            .line(.init(kind: .ctx, text: "return a", oldNo: 13, newNo: 12)),
            .line(.init(kind: .add, text: "// done", oldNo: nil, newNo: 13)),
        ], "git's file header and the no-newline marker are dropped; numbers follow the @@ header")
    }

    func testAHunkHeaderWithoutCountsStillNumbers() {
        XCTAssertEqual(WorktreeDiff.hunkStarts("@@ -1 +1 @@")?.0, 1)
        XCTAssertEqual(WorktreeDiff.hunkStarts("@@ -0,0 +1,3 @@")?.1, 1)
        XCTAssertNil(WorktreeDiff.hunkStarts("@@ nonsense @@"))
    }

    func testABlankContextLineIsKept() {
        let rows = WorktreeDiff.parse("@@ -1,2 +1,2 @@\n \n-x\n+y\n")
        XCTAssertEqual(rows[1], .line(.init(kind: .ctx, text: "", oldNo: 1, newNo: 1)))
    }

    // MARK: split

    func testSplitZipsDeletionsAgainstAdditionsAndMirrorsContext() {
        let split = WorktreeDiff.splitRows(WorktreeDiff.parse(patch))
        XCTAssertEqual(split, [
            .hunk("@@ -10,4 +10,5 @@ function lanes() {"),
            .pair(left: .init(kind: .ctx, text: "const a = 1", no: 10), right: .init(kind: .ctx, text: "const a = 1", no: 10)),
            .pair(left: .init(kind: .del, text: "const b = 2", no: 11), right: .init(kind: .add, text: "const b = 20", no: 11)),
            .pair(left: .init(kind: .del, text: "const c = 3", no: 12), right: nil),
            .pair(left: .init(kind: .ctx, text: "return a", no: 13), right: .init(kind: .ctx, text: "return a", no: 12)),
            .pair(left: nil, right: .init(kind: .add, text: "// done", no: 13)),
        ])
    }

    func testTheViewOpensOnSplitAsTheWebDoes() {
        XCTAssertEqual(WorktreeDiff.Mode.default, .split)
        XCTAssertEqual(WorktreeDiff.Mode(rawValue: "unified"), .unified, "the web's stored value reads back")
    }

    // MARK: tree

    func testTheTreeCompactsSingleFolderChainsAndListsFoldersFirst() {
        let nodes = WorktreeDiff.tree([f("src/serve/b.ts", 3, 1), f("README.md"), f("src/serve/a.ts", 2, 2),
                                       f("src/serve/lanes/x.ts", 5)])
        XCTAssertEqual(nodes.count, 2)
        guard case .folder(let src) = nodes[0] else { return XCTFail("folders come first") }
        XCTAssertEqual(src.name, "src/serve", "src holds only serve, so they are one row")
        XCTAssertEqual(src.path, "src/serve")
        XCTAssertEqual(src.fileCount, 3)
        XCTAssertEqual(src.add, 10)
        XCTAssertEqual(src.del, 3)
        XCTAssertEqual(WorktreeDiff.treeOrder(nodes).map(\.path),
                       ["src/serve/lanes/x.ts", "src/serve/a.ts", "src/serve/b.ts", "README.md"])
        XCTAssertEqual(WorktreeDiff.firstFile([f("z.ts"), f("a/b.ts")]), "a/b.ts", "the first file is the tree's first")
        XCTAssertEqual(WorktreeDiff.firstViewableFile([f("a/logo.png", -1, -1), f("b.ts")]), "b.ts",
                       "All changes opens on the first file with a text diff")
        XCTAssertEqual(WorktreeDiff.firstViewableFile([f("a/logo.png", -1, -1)]), "a/logo.png", "else on the first")
    }

    func testABinaryOnlyFolderIsMarkedSoItStartsShut() {
        let nodes = WorktreeDiff.tree([f("dist/app.png", -1, -1), f("src/a.ts")])
        guard case .folder(let dist) = nodes[0], case .folder(let src) = nodes[1] else { return XCTFail() }
        XCTAssertTrue(dist.binaryOnly)
        XCTAssertEqual(dist.add, 0, "a binary file adds no lines")
        XCTAssertFalse(src.binaryOnly)
    }

    func testTheFoldersOnTheShownFilesPathAreTheOnesToOpen() {
        let nodes = WorktreeDiff.tree([f("dist/img/a.png", -1, -1), f("dist/b.js"), f("src/a.ts")])
        XCTAssertEqual(WorktreeDiff.folders(toReveal: "dist/img/a.png", in: nodes), ["dist", "dist/img"])
        XCTAssertEqual(WorktreeDiff.folders(toReveal: "README.md", in: nodes), [])
    }

    func testNavigationFollowsTheTreeOrder() {
        let order = ["a", "b", "c"]
        XCTAssertEqual(WorktreeDiff.navigation(order: order, active: "b"),
                       .init(previous: "a", next: "c", position: "2/3"))
        XCTAssertEqual(WorktreeDiff.navigation(order: order, active: "a").previous, nil)
        XCTAssertEqual(WorktreeDiff.navigation(order: order, active: "c").next, nil)
        XCTAssertEqual(WorktreeDiff.navigation(order: order, active: "zz").position, "")
    }

    func testACommitsFileShowsMoreWhenAnotherCommitOrUncommittedWorkTouchesIt() {
        func c(_ sha: String, _ paths: [String]) -> BranchCommit {
            BranchCommit(sha: sha, subject: sha, committedAt: "2026-12-09T07:00:00Z",
                         files: paths.map { BranchCommitFile(path: $0, additions: 1, deletions: 0) })
        }
        let commits = [c("1", ["a", "b"]), c("2", ["b"])]
        XCTAssertFalse(WorktreeDiff.showsMoreThanCommit(commits[0], among: commits, path: "a", worktreeDirty: false))
        XCTAssertTrue(WorktreeDiff.showsMoreThanCommit(commits[0], among: commits, path: "b", worktreeDirty: false))
        XCTAssertTrue(WorktreeDiff.showsMoreThanCommit(commits[0], among: commits, path: "a", worktreeDirty: true))
    }

    // MARK: sheet size

    func testTheSheetOpensSmallerThanItsWindowAndKeepsTheSizeItWasGiven() {
        let big = CGSize(width: 1800, height: 1600)
        XCTAssertEqual(WorktreeDiff.sheetSize(room: big, remembered: nil), CGSize(width: 1200, height: 820),
                       "a big window gets the default, not the whole window")
        XCTAssertEqual(WorktreeDiff.sheetSize(room: CGSize(width: 1100, height: 700), remembered: nil),
                       CGSize(width: 990, height: 630), "a smaller window: 90% of it")
        XCTAssertEqual(WorktreeDiff.sheetSize(room: CGSize(width: 800, height: 500), remembered: nil),
                       WorktreeDiff.sheetMinimum, "never under the minimum")
        XCTAssertEqual(WorktreeDiff.sheetSize(room: big, remembered: CGSize(width: 1500, height: 1000)),
                       CGSize(width: 1500, height: 1000), "the size the person dragged it to comes back")
        XCTAssertEqual(WorktreeDiff.sheetSize(room: CGSize(width: 1200, height: 800), remembered: CGSize(width: 1500, height: 1000)),
                       CGSize(width: 1140, height: 760), "a remembered size still fits a smaller window")
        XCTAssertEqual(WorktreeDiff.sheetSize(room: big, remembered: CGSize(width: 10, height: 10)),
                       CGSize(width: 1200, height: 820), "a stored size under the minimum is ignored")
    }

    // MARK: syntax

    private func runs(_ line: String, _ path: String) -> [String] {
        let lang = try! XCTUnwrap(DiffSyntax.language(forPath: path))
        let segs = DiffSyntax.segments(line, lang)
        XCTAssertEqual(segs.map(\.text).joined(), line, "the runs join back to the line")
        return segs.compactMap { s in s.token.map { "\($0):\(s.text)" } }
    }

    func testScriptLinesColourKeywordsStringsNumbersFunctionsAndComments() {
        XCTAssertEqual(runs(#"const n = lanes("hour", 24) // T-1"#, "src/a.tsx"),
                       ["keyword:const", "function:lanes", #"string:"hour""#, "number:24", "comment:// T-1"])
        XCTAssertEqual(runs("return null /* none */ ?? x", "a.js"),
                       ["keyword:return", "literal:null", "comment:/* none */"])
        XCTAssertEqual(runs(#"x = "a \" b" + y2"#, "a.ts"), [#"string:"a \" b""#], "an escaped quote stays in the string; y2 is a name")
    }

    func testOtherLanguagesUseTheirOwnCommentsAndWords() {
        XCTAssertEqual(runs("def f(x): # why", "a.py"), ["keyword:def", "function:f", "comment:# why"])
        XCTAssertEqual(runs("SELECT id FROM t -- all", "q.sql"), ["keyword:SELECT", "keyword:FROM", "comment:-- all"])
        XCTAssertEqual(runs(#"{"on": true, "n": 3}"#, "a.json"), [#"string:"on""#, "literal:true", #"string:"n""#, "number:3"])
        XCTAssertEqual(runs("fn f<'a>(x: &'a str)", "a.rs"), ["keyword:fn"], "a lifetime is not a string")
        XCTAssertNil(DiffSyntax.language(forPath: "README.md"), "unknown and markdown files stay plain")
        XCTAssertNil(DiffSyntax.language(forPath: "Makefile"))
        XCTAssertNil(DiffSyntax.language(forPath: "a.d/Makefile"), "a dot in a folder name is not an extension")
    }
}

import XCTest
@testable import OrbitKit

final class MarkdownTests: XCTestCase {

    func testHeadingLevelsAndStripsHashes() {
        XCTAssertEqual(parseMarkdownBlocks("## Skill created: bytefinder"),
                       [.heading(level: 2, text: "Skill created: bytefinder")])
        // 1..6 only; 7 hashes is not a heading → paragraph
        XCTAssertEqual(parseMarkdownBlocks("####### too deep"),
                       [.paragraph(text: "####### too deep")])
        // `#` without a trailing space is not ATX → paragraph
        XCTAssertEqual(parseMarkdownBlocks("#nospace"),
                       [.paragraph(text: "#nospace")])
    }

    func testParagraphFoldsSoftNewlines() {
        XCTAssertEqual(parseMarkdownBlocks("line one\nline two"),
                       [.paragraph(text: "line one\nline two")])
        // a blank line breaks paragraphs
        XCTAssertEqual(parseMarkdownBlocks("a\n\nb"),
                       [.paragraph(text: "a"), .paragraph(text: "b")])
    }

    func testBulletAndOrderedLists() {
        XCTAssertEqual(parseMarkdownBlocks("- FROM cnch\n- tea_app_id"),
                       [.list(items: [
                            MarkdownListItem(indent: 0, ordered: false, number: nil, text: "FROM cnch"),
                            MarkdownListItem(indent: 0, ordered: false, number: nil, text: "tea_app_id"),
                       ])])
        XCTAssertEqual(parseMarkdownBlocks("1. bytefinder debug\n2. clickhouse translate"),
                       [.list(items: [
                            MarkdownListItem(indent: 0, ordered: true, number: 1, text: "bytefinder debug"),
                            MarkdownListItem(indent: 0, ordered: true, number: 2, text: "clickhouse translate"),
                       ])])
    }

    func testNestedListIndentDepth() {
        // 0 / 2 / 4 spaces → depth 0 / 1 / 2 regardless of the absolute indent unit.
        let blocks = parseMarkdownBlocks("- a\n  - b\n    - c\n- d")
        guard case .list(let items) = blocks[0] else { return XCTFail("expected a list") }
        XCTAssertEqual(items.map(\.indent), [0, 1, 2, 0])
        XCTAssertEqual(items.map(\.text), ["a", "b", "c", "d"])
    }

    func testTaskListKeepsCheckedState() {
        // A GFM task list: the parser eats the `[ ]` / `[x]` marker, so the checked state has to
        // survive on the item itself — otherwise `- [ ]` and `- [x]` render identically (the bug).
        // Web's remark-gfm draws each as an `<input type="checkbox" disabled>`, checked or not.
        let blocks = parseMarkdownBlocks("- [ ] unchecked\n- [x] checked\n- plain")
        guard case .list(let items) = blocks[0] else { return XCTFail("expected a list") }
        XCTAssertEqual(items.map(\.text), ["unchecked", "checked", "plain"])
        // Three distinguishable states, and the two task items disagree.
        XCTAssertEqual(items.map(\.checkbox), [false, true, nil])
        XCTAssertNotEqual(items[0].checkbox, items[1].checkbox)
        // Negative control: a plain bullet is not a task item, and neither is a literal `[x]` that
        // isn't the item's leading marker.
        XCTAssertNil(items[2].checkbox)
        guard case .list(let mid) = parseMarkdownBlocks("- done [x] already")[0] else {
            return XCTFail("expected a list")
        }
        XCTAssertNil(mid[0].checkbox)
        XCTAssertEqual(mid[0].text, "done [x] already")
        // Uppercase `[X]` is checked too, and a nested task item keeps both depth and state.
        guard case .list(let nested) = parseMarkdownBlocks("- [X] top\n  - [ ] under")[0] else {
            return XCTFail("expected a list")
        }
        XCTAssertEqual(nested.map(\.indent), [0, 1])
        XCTAssertEqual(nested.map(\.checkbox), [true, false])
        // An ordered task item keeps its number as well as its state — the renderers draw both,
        // like web's `<ol>` marker beside the `<input>`.
        guard case .list(let ordered) = parseMarkdownBlocks("1. [x] shipped")[0] else {
            return XCTFail("expected a list")
        }
        XCTAssertEqual(ordered[0].number, 1)
        XCTAssertEqual(ordered[0].checkbox, true)
    }

    func testBoldBulletIsNotConfusedWithRule() {
        // "**On-corp:** ..." starts with '*' but the next char isn't a space → paragraph, not a bullet.
        XCTAssertEqual(parseMarkdownBlocks("**On-corp:** direct, fast"),
                       [.paragraph(text: "**On-corp:** direct, fast")])
        // A real thematic break.
        XCTAssertEqual(parseMarkdownBlocks("---"), [.rule])
        XCTAssertEqual(parseMarkdownBlocks("***"), [.rule])
    }

    func testFencedCodeBlockWithLanguage() {
        let md = "```sh\nbash result_to_hive.sh zf95\n```"
        XCTAssertEqual(parseMarkdownBlocks(md),
                       [.code(language: "sh", code: "bash result_to_hive.sh zf95")])
    }

    func testFencedCodeKeepsMarkdownCharsVerbatim() {
        // Lines that look like headings/lists inside a fence are NOT parsed.
        let md = "```\n## not a heading\n- not a bullet\n```"
        XCTAssertEqual(parseMarkdownBlocks(md),
                       [.code(language: nil, code: "## not a heading\n- not a bullet")])
    }

    func testUnterminatedFenceClosesAtEOF() {
        XCTAssertEqual(parseMarkdownBlocks("```\nx = 1"),
                       [.code(language: nil, code: "x = 1")])
    }

    func testBlockquote() {
        XCTAssertEqual(parseMarkdownBlocks("> quoted line\n> second"),
                       [.quote(text: "quoted line\nsecond")])
    }

    func testGfmTableParsesIntoTableBlock() {
        // The screenshot's failure mode: a GFM pipe table must become a .table block, not a
        // paragraph of literal pipes. Cells carry inline source; multibyte (Chinese) is preserved.
        let md = """
        | app_id | status | 动作 |
        |---|---|---|
        | 55 | ready | 标记完成 |
        | 303039 | pending | 评论 |
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .table(MarkdownTable(
                headers: ["app_id", "status", "动作"],
                rows: [["55", "ready", "标记完成"], ["303039", "pending", "评论"]],
                alignments: [.none, .none, .none]
            )),
        ])
    }

    func testTableColumnAlignments() {
        let md = """
        | L | C | R |
        |:--|:--:|--:|
        | 1 | 2 | 3 |
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .table(MarkdownTable(
                headers: ["L", "C", "R"],
                rows: [["1", "2", "3"]],
                alignments: [.left, .center, .right]
            )),
        ])
    }

    func testTableCellKeepsInlineMarkdown() {
        let md = """
        | name | note |
        |---|---|
        | **bold** | a `code` b |
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .table(MarkdownTable(
                headers: ["name", "note"],
                rows: [["**bold**", "a `code` b"]],
                alignments: [.none, .none]
            )),
        ])
    }

    func testTableCellBlocksSplitsOutImages() {
        // A reply that listed its slide images in a table showed empty cells on iOS.
        XCTAssertEqual(tableCellBlocks("![Flywheel](orbit-attachment:abc)"),
                       [.image(source: "orbit-attachment:abc", alt: "Flywheel")])
        XCTAssertEqual(tableCellBlocks("**Slide** ![x](orbit-attachment:abc) after"), [
            .paragraph(text: "**Slide**"),
            .image(source: "orbit-attachment:abc", alt: "x"),
            .paragraph(text: "after"),
        ])
    }

    func testTableCellBlocksLeavesOtherCellsAsTheirSource() {
        XCTAssertEqual(tableCellBlocks("a `code` b"), [.paragraph(text: "a `code` b")])
        XCTAssertEqual(tableCellBlocks("1."), [.paragraph(text: "1.")])
        XCTAssertEqual(tableCellBlocks("- x ![i](orbit-attachment:a)"),
                       [.paragraph(text: "- x ![i](orbit-attachment:a)")])
    }

    func testTableCellLinksFile() {
        for cell in ["[talk.pptx](orbit-drive:35K1Gjai2F4NkWN41uxfr)", "[talk.pdf](orbit-document:abc)",
                     "see [talk.pdf](orbit-attachment:abc \"talk.pdf\")", "[App.tsx](src/web/App.tsx:42)"] {
            XCTAssertTrue(tableCellLinksFile(cell), cell)
        }
        for cell in ["PPTX", "a `code` b", "[site](https://example.com/a.pdf)", "[a task](orbit-task:abc)",
                     "![shot](orbit-attachment:abc)"] {
            XCTAssertFalse(tableCellLinksFile(cell), cell)
        }
    }

    func testTableCellLinksReference() {
        for cell in ["[a task](orbit-task:abc)", "after [one](orbit-session:abc) ends"] {
            XCTAssertTrue(tableCellLinksReference(cell), cell)
        }
        for cell in ["orbit-task:abc", "[site](https://example.com)", "[talk.pdf](orbit-document:abc)"] {
            XCTAssertFalse(tableCellLinksReference(cell), cell)
        }
    }

    func testMixedDocumentLikeTheScreenshot() {
        let md = """
        ## Skill created: bytefinder

        It chains the **two real** caps:
        1. bytefinder debug
        2. clickhouse translate

        Run it with:
        ```sh
        bash result_to_hive.sh zf95 sg
        ```
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .heading(level: 2, text: "Skill created: bytefinder"),
            .paragraph(text: "It chains the **two real** caps:"),
            .list(items: [
                MarkdownListItem(indent: 0, ordered: true, number: 1, text: "bytefinder debug"),
                MarkdownListItem(indent: 0, ordered: true, number: 2, text: "clickhouse translate"),
            ]),
            .paragraph(text: "Run it with:"),
            .code(language: "sh", code: "bash result_to_hive.sh zf95 sg"),
        ])
    }

    func testStandaloneAttachmentImageBecomesImageBlock() {
        // The runner (and hand-authored agent messages) reference an uploaded attachment this way.
        XCTAssertEqual(
            parseMarkdownBlocks("![Orbit prototype](orbit-attachment:019f491a-fe9e-7e01)"),
            [.image(source: "orbit-attachment:019f491a-fe9e-7e01", alt: "Orbit prototype")])
        // A title after the id lives on `Image.title`, so `source` stays the bare scheme+id.
        XCTAssertEqual(
            parseMarkdownBlocks("![shot](orbit-attachment:abc123 \"shot.png\")"),
            [.image(source: "orbit-attachment:abc123", alt: "shot")])
    }

    func testTextThenImageSplitsIntoParagraphAndImage() {
        // Text and a trailing image with only a soft break between them are ONE CommonMark paragraph;
        // the image must still surface as its own block instead of being folded into the prose.
        XCTAssertEqual(
            parseMarkdownBlocks("Here it is:\n![p](orbit-attachment:xyz)"),
            [.paragraph(text: "Here it is:"), .image(source: "orbit-attachment:xyz", alt: "p")])
    }

    func testRemoteAndInlineImagesStillParse() {
        // A plain http(s) image is an image block too (the view decides how to load it).
        XCTAssertEqual(
            parseMarkdownBlocks("![](https://example.com/a.png)"),
            [.image(source: "https://example.com/a.png", alt: "")])
        // An image mid-sentence splits the prose around it.
        XCTAssertEqual(
            parseMarkdownBlocks("before ![m](orbit-attachment:i) after"),
            [.paragraph(text: "before"),
             .image(source: "orbit-attachment:i", alt: "m"),
             .paragraph(text: "after")])
    }

    func testImagesInsideListItemsBecomeImageBlocks() {
        let md = """
        - **iOS Simulator (iPhone 17 Pro):**
          ![ios-chinese-light.png](orbit-attachment:aaa)
          ![ios-chinese-dark.png](orbit-attachment:bbb)

        - **Android Emulator (Pixel 10 Pro):**

          ![android-chinese-light.png](orbit-attachment:ccc)
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .list(items: [MarkdownListItem(indent: 0, ordered: false, number: nil, text: "**iOS Simulator (iPhone 17 Pro):**")]),
            .image(source: "orbit-attachment:aaa", alt: "ios-chinese-light.png"),
            .image(source: "orbit-attachment:bbb", alt: "ios-chinese-dark.png"),
            .list(items: [MarkdownListItem(indent: 0, ordered: false, number: nil, text: "**Android Emulator (Pixel 10 Pro):**")]),
            .image(source: "orbit-attachment:ccc", alt: "android-chinese-light.png"),
        ])
        XCTAssertEqual(
            parseMarkdownBlocks("- ![only.png](orbit-attachment:ddd)"),
            [.image(source: "orbit-attachment:ddd", alt: "only.png")])
    }

    // MARK: - splitStreamingMarkdown (progressive streaming)

    /// Assert the split matches, and always that it's lossless (the parts add up to the source) — the
    /// parts render adjacently, so a dropped or duplicated character would corrupt the reply.
    private func assertSplit(_ source: String, stable: String, tail: String, open: String = "", undecided: String = "",
                             file: StaticString = #filePath, line: UInt = #line) {
        let parts = splitStreamingMarkdown(source)
        XCTAssertEqual(String(parts.stable), stable, "stable", file: file, line: line)
        XCTAssertEqual(String(parts.tail), tail, "tail", file: file, line: line)
        XCTAssertEqual(String(parts.open), open, "open", file: file, line: line)
        XCTAssertEqual(String(parts.undecided), undecided, "undecided", file: file, line: line)
        XCTAssertEqual(String(parts.stable + parts.tail + parts.open + parts.undecided), source, "lossless", file: file, line: line)
    }

    func testSplitEmptyAndNoBoundaryYet() {
        assertSplit("", stable: "", tail: "")
        // A single growing paragraph has no completed block yet — all tail.
        assertSplit("Hello, still typ", stable: "", tail: "Hello, still typ")
        assertSplit("one line\n", stable: "", tail: "one line\n")
    }

    func testSplitCompletedParagraphThenGrowingTail() {
        assertSplit("Para one is done.\n\nPara two starts **bol",
                    stable: "Para one is done.\n\n", tail: "Para two starts **bol")
    }

    func testSplitOnlyLastBoundaryIsStable() {
        assertSplit("A\n\nB\n\nC still going",
                    stable: "A\n\nB\n\n", tail: "C still going")
    }

    func testSplitOpenFenceIsItsOwnPart() {
        assertSplit("intro\n\n```py\ncode\n",
                    stable: "intro\n\n", tail: "", open: "```py\ncode\n")
        // A blank line *inside* the open fence is not a block boundary.
        assertSplit("intro\n\n```py\ndef f():\n\n    return 1\n",
                    stable: "intro\n\n", tail: "", open: "```py\ndef f():\n\n    return 1\n")
        // A paragraph right above the fence is still plain text.
        assertSplit("run this:\n```sh\nls", stable: "", tail: "run this:\n", open: "```sh\nls")
    }

    func testAnOpenFenceDrawsTheBlockItClosesAs() {
        let code = MarkdownBlock.code(language: "text", code: "Zadig\n├── Reforge")
        XCTAssertEqual(parseMarkdownBlocks(String(splitStreamingMarkdown("```text\nZadig\n├── Reforge").open)), [code])
        XCTAssertEqual(parseMarkdownBlocks(String(splitStreamingMarkdown("```text\nZadig\n├── Reforge\n```").stable)), [code])
    }

    func testSplitFenceClosesOnlyAtItsOwnMark() {
        assertSplit("````md\n```py\nx\n```\n\ny", stable: "", tail: "", open: "````md\n```py\nx\n```\n\ny")
        assertSplit("~~~\n```\n", stable: "", tail: "", open: "~~~\n```\n")
        // Inline code in three backticks opens nothing.
        assertSplit("```ls``` lists\n\nnext", stable: "```ls``` lists\n\n", tail: "next")
    }

    func testSplitDeeplyIndentedOpenFenceStaysPlain() {
        assertSplit("- a\n  - b\n    ```sh\n    ls", stable: "", tail: "- a\n  - b\n    ```sh\n    ls")
    }

    func testSplitClosedFenceBecomesStable() {
        assertSplit("intro\n\n```py\ncode\n```\n\ndone",
                    stable: "intro\n\n```py\ncode\n```\n\n", tail: "done")
        // The closing line completes the block; it doesn't go back to plain text until a blank line.
        assertSplit("```py\ncode\n```\ndone", stable: "```py\ncode\n```\n", tail: "done")
    }

    func testSplitHeadingRendersOnceBlankFollows() {
        // Before the blank line the heading is raw tail; once it lands the heading is stable.
        assertSplit("## Title", stable: "", tail: "## Title")
        assertSplit("## Title\n\nbody", stable: "## Title\n\n", tail: "body")
    }

    func testSplitATableIsDrawnAsOneFromItsSecondLine() {
        // Its first line waits, undrawn, for the line that decides it.
        assertSplit("intro\n\n| a |", stable: "intro\n\n", tail: "", undecided: "| a |")
        assertSplit("| a |\n", stable: "", tail: "", undecided: "| a |\n")
        assertSplit("| a |\n|--", stable: "", tail: "", undecided: "| a |\n|--")
        assertSplit("| a |\n|---|\n", stable: "", tail: "", open: "| a |\n|---|\n")
        assertSplit("see:\n| a |\n|---|\n| 1", stable: "", tail: "see:\n", open: "| a |\n|---|\n| 1")
        assertSplit("| a |\n|---|\n| 1 |\n\nnext", stable: "| a |\n|---|\n| 1 |\n\n", tail: "next")
        assertSplit("| a |\n|---|\n```sh\nls", stable: "| a |\n|---|\n", tail: "", open: "```sh\nls")
    }

    func testSplitALineWithBarsThatIsNoTableIsPlainText() {
        assertSplit("| a |\nprose", stable: "", tail: "| a |\nprose")
        assertSplit("a | b\nprose", stable: "", tail: "a | b\nprose")
        assertSplit("| a |\n\nprose", stable: "| a |\n\n", tail: "prose")
    }

    /// Every length a reveal can stop at: the table is one table, with nothing below it.
    func testATableCutAnywhereIsNeverDrawnWithItsBars() {
        let table = "| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 | 4 |\n"
        for length in 1...table.count {
            let parts = splitStreamingMarkdown(String(table.prefix(length)))
            XCTAssertEqual(String(parts.tail), "", "at \(length)")
            let blocks = parseMarkdownBlocks(String(parts.open))
            guard !blocks.isEmpty else { continue }
            guard blocks.count == 1, case .table = blocks[0] else { return XCTFail("at \(length): \(blocks)") }
        }
        assertSplit("| a |\n|---|\n|", stable: "", tail: "", open: "| a |\n|---|\n", undecided: "|")
    }

    func testAnOpenTableDrawsAsATable() {
        let open = String(splitStreamingMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n| 3").open)
        guard case .table? = parseMarkdownBlocks(open).first else { return XCTFail("drawn as \(parseMarkdownBlocks(open))") }
        XCTAssertEqual(parseMarkdownBlocks(open).count, 1)
    }

    // MARK: bold that CJK punctuation leaves drawn with its stars
    //
    // The same inputs as the web `cjkMarkdown.test.ts` and Android's `CjkMarkdownTest`, so the three read one rule.

    func testTheMendMovesTheMarkThatKeepsTheStarsDrawn() {
        for (markdown, mended) in [("**做法：**照上个项目的办法", "**做法**：照上个项目的办法"),
                                   ("这是**“重点”**内容", "这是“**重点**”内容"),
                                   ("**注意：**run this", "**注意**：run this"),
                                   ("**note:**中文", "**note**:中文"),
                                   ("- **跑哪一版？**我的建议", "- **跑哪一版**？我的建议"),
                                   ("**做法（注意）：**照", "**做法（注意）**：照"),
                                   ("**运行 `npm test`：**然后", "**运行 `npm test`**：然后"),
                                   ("**好**的：**做法：**照", "**好**的：**做法**：照"),
                                   ("**涨幅 10%**以上", "**涨幅 10**%以上"),
                                   ("用**C++**写", "用**C+**+写"),
                                   ("这是**✅完成**内容", "这是✅**完成**内容"),
                                   ("**a *b*：**c", "**a *b***：c"),
                                   ("**[做法](orbit-task:34q)：**照", "**[做法](orbit-task:34q)**：照"),
                                   ("**[`a*b`](u)：**照", "**[`a*b`](u)**：照"),
                                   ("```\ncode\n```\n**做法：**照", "```\ncode\n```\n**做法**：照"),
                                   ("**做法：**照\r\n**注意：**看", "**做法**：照\r\n**注意**：看")] {
            XCTAssertEqual(mendCjkMarkdown(markdown), mended)
        }
    }

    func testTheMendLeavesAloneWhatIsNotThisMisfire() {
        for markdown in ["**note:**word",                 // no CJK at the marks
                         "a**-1 和 b**2",                  // a power
                         "值**-1 和 b**2",                 // a power beside CJK
                         "src/tasks/**和 lib/**目录",       // paths
                         "目录**/b 和 c**/d",              // a path beside CJK
                         "目录**.ts 和 lib/**.js",         // a glob on a file name
                         "**做法：** 照",                  // already flanking, a space outside
                         "**做法：**，照",                 // already flanking, punctuation outside
                         "**做法：**",                     // already flanking, the end of the line
                         "**做法**：照",                   // already flanking, no mark inside
                         "`**做法：**照`",                 // a code span
                         "**[做法](https://a.com)**照",    // a link
                         "**![图](a.png)**照",             // an image
                         "这是**![图](a.png)**照",         // an image after CJK
                         "**[做法][ref]**照",              // a reference link
                         "这是**![图][ref]**照",           // a reference image after CJK
                         "<https://a.com/**做法：**照>",   // stars in an autolink's address
                         "**做法[^1]**后面",               // a footnote
                         "**看 <https://a.com>**照",       // an autolink
                         "**a&amp;**照",                   // an entity
                         "**做法\\:**照",                  // an escaped mark
                         "**做法\\**照",                   // an escaped backslash, not its star
                         "**做法：**`x`",                  // already flanking, code outside
                         "**做法：**[链接](u)",            // already flanking, a link outside
                         "\\*\\*做法：\\*\\*照",           // escaped stars
                         "\\**做法：**照",                 // an escaped star
                         "***做法：**照",                  // three stars opening
                         "** BUILD SUCCEEDED **，然后",    // stars with spaces inside
                         "这是**「 重点**内容",            // a space would take the mark's place
                         "***做法：***照",                 // bold and italic
                         "**：**照",                       // nothing left to be bold
                         "没有星号：这里",                 // no stars
                         "```\n**做法：**照\n```",         // a fenced block
                         "~~~\n**做法：**照\n~~~",         // a tilde fence
                         "> ```\n> **做法：**照\n> ```",   // a fence in a quote
                         "```\n**做法：**照"] {            // a fence cut off
            XCTAssertEqual(mendCjkMarkdown(markdown), markdown)
        }
    }

    /// Through the parser the view reads: the marks now close, so the paragraph's text comes out as
    /// bold swift-markdown itself formatted, and not as a line it escaped.
    func testTheParserReadsTheMendedBold() {
        XCTAssertEqual(parseMarkdownBlocks("**做法：**照上个项目的办法"), [.paragraph(text: "**做法**：照上个项目的办法")])
        XCTAssertEqual(parseMarkdownBlocks("这是**“重点”**内容"), [.paragraph(text: "这是“**重点**”内容")])
    }

    // MARK: a bare URL that CJK runs straight on from

    func testTheMendEndsABareUrlWhereTheAddressEnds() {
        for (markdown, mended) in [("打开 https://orbitd.io，也就是你的账号。", "打开 <https://orbitd.io>，也就是你的账号。"),
                                   ("地址 **http://217.216.108.220:2087**（IPv4 明文", "地址 **<http://217.216.108.220:2087>**（IPv4 明文"),
                                   ("**http://192.168.1.12:8765/**，点“下载”", "**<http://192.168.1.12:8765/>**，点“下载”"),
                                   ("http://localhost:2376看看", "<http://localhost:2376>看看"),
                                   ("https://a.com/docs查看说明", "<https://a.com/docs>查看说明"),
                                   ("https://zh.wikipedia.org/wiki/中文，然后", "<https://zh.wikipedia.org/wiki/中文>，然后"),
                                   ("https://zh.wikipedia.org/wiki/中文_语言。", "<https://zh.wikipedia.org/wiki/中文_语言>。"),
                                   ("(see http://a.com)，然后", "(see <http://a.com>)，然后"),
                                   ("http://a.com/x_(y)，然后", "<http://a.com/x_(y)>，然后"),
                                   ("http://a.com.，然后", "<http://a.com>.，然后"),
                                   ("“http://a.com”是地址", "“<http://a.com>”是地址"),
                                   ("地址http://a.com，然后", "地址<http://a.com>，然后"),
                                   ("http://a.com?x=1&y=2，然后", "<http://a.com?x=1&y=2>，然后"),
                                   ("**看 http://a.com：**然后", "**看 <http://a.com>**：然后"),
                                   ("http://a.com/**/b，然后**做法：**照", "<http://a.com/**/b>，然后**做法**：照")] {
            XCTAssertEqual(mendCjkMarkdown(markdown), mended)
        }
    }

    func testTheMendLeavesAloneWhatIsNotABareUrlToEnd() {
        for markdown in ["plain http://a.com/x then words",          // one that stops at a space
                         "https://zh.wikipedia.org/wiki/中文 是页面", // a path segment that opens on CJK
                         "xhttp://a.com，然后",                       // a scheme inside a word
                         "http://，然后",                             // no address
                         "http://**，然后",                           // no address, only marks
                         "`http://a.com，然后`",                      // a code span
                         "[链接](http://a.com/路径，然后)",            // a link's address
                         "[http://a.com，然后](http://a.com)",        // a link's text
                         "![图](http://a.com/图，一)",                 // an image's address
                         "<http://a.com，然后>",                      // an autolink
                         "[ref]: http://a.com/路径，然后",             // a reference definition
                         "```\nhttp://a.com，然后\n```"] {            // a fenced block
            XCTAssertEqual(mendCjkMarkdown(markdown), markdown)
        }
    }

    /// Through the parser the view reads: an explicit link, so the view's detector leaves it alone
    /// (`LinkDetection.linkifying` skips text that already holds a link), and bold that closes.
    func testTheParserReadsTheMendedUrl() {
        XCTAssertEqual(parseMarkdownBlocks("打开 https://orbitd.io，也就是"), [.paragraph(text: "打开 <https://orbitd.io>，也就是")])
        XCTAssertEqual(parseMarkdownBlocks("地址 **http://a.com:2087**（IPv4"), [.paragraph(text: "地址 **<http://a.com:2087>**（IPv4")])
    }

    func testLooseListItemKeepsContinuationParagraphsAndNestedBlocks() {
        let md = """
        1. First paragraph

           Second paragraph in same item

           ```sh
           echo hello
           ```

           > Quoted note inside item

        2. Next item
        """
        XCTAssertEqual(parseMarkdownBlocks(md), [
            .list(items: [
                MarkdownListItem(indent: 0, ordered: true, number: 1, text: "First paragraph"),
                MarkdownListItem(indent: 0, ordered: true, number: nil, text: "Second paragraph in same item", continuation: true),
            ]),
            .code(language: "sh", code: "echo hello"),
            .quote(text: "Quoted note inside item"),
            .list(items: [
                MarkdownListItem(indent: 0, ordered: true, number: 2, text: "Next item"),
            ]),
        ])
    }
}

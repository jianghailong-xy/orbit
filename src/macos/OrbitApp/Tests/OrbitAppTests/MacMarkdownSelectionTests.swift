import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacMarkdownSelectionTests: XCTestCase {

    private func hostView<V: View>(_ view: V, width: CGFloat = 720, height: CGFloat = 800) -> (NSWindow, NSHostingView<AnyView>) {
        let wrapped = AnyView(view.frame(width: width, alignment: .topLeading).fixedSize(horizontal: false, vertical: true))
        let host = NSHostingView(rootView: wrapped)
        host.frame = NSRect(x: 0, y: 0, width: width, height: height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        return (window, host)
    }

    private func findSelectableViews(in view: NSView) -> [MacSelectableTextView] {
        var out: [MacSelectableTextView] = []
        if let tv = view as? MacSelectableTextView { out.append(tv) }
        for sub in view.subviews {
            out.append(contentsOf: findSelectableViews(in: sub))
        }
        return out
    }

    func testMultiLineMarkdownCoalescesIntoSingleSelectableTextViewAndCopiesCleanly() throws {
        let md = """
        ### Summary

        Intro paragraph with `inline_code` and a [file](.github/workflows/release.yml).

        1. First item `ready:True`
        2. Second item
           - Nested bullet alpha
           - Nested bullet beta
        3. Third item

        - [x] Done task
        - [ ] Open task

        > Quoted line one
        > Quoted line two
        """
        let (_, host) = hostView(MarkdownView(source: md))
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 1, "heading, paragraph, lists, task items, and quote must share one selection domain")

        let tv = try XCTUnwrap(views.first)
        let fullLen = tv.textStorage?.length ?? 0
        XCTAssertGreaterThan(fullLen, 40)

        // Select across the entire multi-block document (headings, list items, nested bullets, quote).
        tv.setSelectedRange(NSRange(location: 0, length: fullLen))
        let copied = tv.selectedPlainText()
        XCTAssertTrue(copied.contains("Summary"))
        XCTAssertTrue(copied.contains("1. First item ready:True"))
        XCTAssertTrue(copied.contains("2. Second item"))
        XCTAssertTrue(copied.contains("• Nested bullet alpha"))
        XCTAssertTrue(copied.contains("• Nested bullet beta"))
        XCTAssertTrue(copied.contains("3. Third item"))
        XCTAssertTrue(copied.contains("Done task"))
        XCTAssertTrue(copied.contains("Open task"))
        XCTAssertTrue(copied.contains("Quoted line one\nQuoted line two"))
        XCTAssertFalse(copied.contains("\u{2028}"), "soft breaks must copy as standard newlines")
        XCTAssertFalse(copied.contains("\u{FFFC}"), "attachments and chip spacers must not leak into copied text")
        XCTAssertFalse(copied.contains("\t"), "list marker tabs must copy as single spaces")
    }

    func testHiddenMarkdownTailExcludedFromCopyAndHoverTogglePreservesSelection() throws {
        let tailHidden = MarkdownTail(
            lead: "Translated",
            action: "Show original",
            url: URL(string: "orbit-translation:flip")!,
            shown: false
        )
        let tailShown = MarkdownTail(
            lead: "Translated",
            action: "Show original",
            url: URL(string: "orbit-translation:flip")!,
            shown: true
        )

        final class Box: ObservableObject {
            @Published var shown = true
        }
        struct Harness: View {
            @ObservedObject var box: Box
            let hidden: MarkdownTail
            let visible: MarkdownTail
            var body: some View {
                MarkdownView(source: "Line one\n\nLine two", tail: box.shown ? visible : hidden)
            }
        }

        let box = Box()
        let (_, host) = hostView(Harness(box: box, hidden: tailHidden, visible: tailShown))
        let tv = try XCTUnwrap(findSelectableViews(in: host).first)
        let total = tv.textStorage?.length ?? 0
        let selection = NSRange(location: 0, length: total)
        tv.setSelectedRange(selection)

        // Copying even when dragging to the very end must exclude "Translated · Show original".
        let copied = tv.selectedPlainText()
        XCTAssertEqual(copied, "Line one\nLine two")
        XCTAssertFalse(copied.contains("Translated"))

        // Toggling hover (`tail.shown`: true -> false) must preserve the active selection.
        box.shown = false
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        host.layoutSubtreeIfNeeded()
        XCTAssertEqual(tv.selectedRange(), selection, "hovering out of a translated bubble must not clear live selection")
    }

    func testActiveProseSelectionClearsPreviousTextView() throws {
        let (_, host) = hostView(
            VStack(alignment: .leading, spacing: 12) {
                MarkdownView(source: "First block alpha")
                MarkdownView(source: "Second block beta")
            }
        )
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 2)
        views[0].setSelectedRange(NSRange(location: 0, length: 5))
        ActiveProseSelection.shared.activate(views[0])
        XCTAssertEqual(views[0].selectedRange().length, 5)

        ActiveProseSelection.shared.activate(views[1])
        XCTAssertEqual(views[0].selectedRange().length, 0, "activating another prose view must clear stale selection")
    }

    func testWrappedInlineCodeChipInHangingListNeverBleedsIntoGutter() throws {
        let longCode = "daily_ready_shard_priority_very_long_command_flag_name_that_forces_wrapping_across_lines"
        let segments = [
            ProseSegment(
                text: "主表 `\(longCode)` 结束",
                role: .body,
                markdown: true,
                codeBackground: true,
                leadingMarker: "1.",
                indent: 0,
                spacingBefore: 0
            )
        ]
        let built = SelectableText.buildAttributedString(segments: segments, defaultInk: .transcript)
        let tv = MacSelectableTextView()
        tv.textStorage?.setAttributedString(built)
        let narrowWidth: CGFloat = 220
        tv.textContainer?.containerSize = NSSize(width: narrowWidth, height: MacSelectableTextView.unboundedHeight)
        tv.proseLayoutManager.ensureLayout(for: tv.textContainer!)

        let para = try XCTUnwrap(built.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)
        XCTAssertGreaterThan(para.headIndent, 10, "ordered list item must have a positive hanging headIndent")

        let allGlyphs = tv.proseLayoutManager.glyphRange(for: tv.textContainer!)
        let rects = tv.proseLayoutManager.chipRects(forGlyphRange: allGlyphs, at: .zero)
        XCTAssertGreaterThanOrEqual(rects.count, 2, "long code chip should wrap onto multiple lines at 220pt width")
        for (_, rect) in rects.dropFirst() {
            XCTAssertGreaterThanOrEqual(
                rect.minX,
                para.headIndent - 0.5,
                "wrapped continuation chip slice must not bleed left into the list number gutter"
            )
        }
    }

    func testFillWidthFalseHugsShortUserBubbleWithoutTrailingLineSpacing() throws {
        let (_, shortHost) = hostView(
            MarkdownView(source: "hi", base: .body, ink: .primary, fillWidth: false),
            width: 500,
            height: 200
        )
        let tv = try XCTUnwrap(findSelectableViews(in: shortHost).first)
        XCTAssertLessThan(tv.frame.width, 60, "short user bubble with fillWidth: false must hug its text")
        XCTAssertLessThan(tv.frame.height, 26, "single-line user bubble must not carry trailing lineSpacing dead space")
    }

    func testLinkRoutingHandlesTailAndRejectsDeadSchemes() throws {
        let coordinator = SelectableText.Coordinator()
        // Disallowed scheme (`javascript:`) must be swallowed and return true (never reach NSWorkspace).
        let handledDead = coordinator.handleLinkClick(URL(string: "javascript:alert(1)")!)
        XCTAssertTrue(handledDead)
    }

    func testInterleavedBilingualReplyCoalescesMultiplePairsIntoOneSelectableTextView() throws {
        let pairs: [BilingualPairs.Pair] = [
            BilingualPairs.Pair(kind: .heading, depth: 0, marker: nil, text: "### 摘要", original: "Summary"),
            BilingualPairs.Pair(kind: .item, depth: 0, marker: "1.", text: "第一项 `alpha`", original: "First item `alpha`"),
            BilingualPairs.Pair(kind: .item, depth: 0, marker: "2.", text: "第二项 `beta`", original: "Second item `beta`"),
        ]
        let (_, host) = hostView(InterleavedReplyView(pairs: pairs))
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 1, "flowable bilingual pairs should coalesce into one selectable text view")

        let tv = try XCTUnwrap(views.first)
        tv.setSelectedRange(NSRange(location: 0, length: tv.textStorage?.length ?? 0))
        let copied = tv.selectedPlainText()
        XCTAssertTrue(copied.contains("摘要"))
        XCTAssertTrue(copied.contains("Summary"))
        XCTAssertTrue(copied.contains("1. 第一项 alpha"))
        XCTAssertTrue(copied.contains("First item alpha"))
        XCTAssertTrue(copied.contains("2. 第二项 beta"))
        XCTAssertTrue(copied.contains("Second item beta"))
    }

    func testMacWikiDocAndArticleProseCoalesceMultipleBlocksForSelection() throws {
        let docJSON = """
        {
          "slug": "architecture",
          "number": "01",
          "title": "Architecture",
          "written": true,
          "sections": [
            {
              "key": "overview",
              "number": 1,
              "title": "Overview",
              "written": true,
              "blocks": [
                { "kind": "heading", "text": "Pipeline" },
                { "kind": "paragraph", "sentences": [
                  { "id": "s1", "text": "First paragraph with `code`.", "status": "sourced", "notes": [1] }
                ]},
                { "kind": "item", "sentences": [
                  { "id": "s2", "text": "Bullet one.", "status": "sourced", "notes": [] }
                ]},
                { "kind": "item", "sentences": [
                  { "id": "s3", "text": "Bullet two.", "status": "sourced", "notes": [] }
                ]}
              ]
            }
          ]
        }
        """
        let doc = try JSONDecoder().decode(WikiDoc.self, from: Data(docJSON.utf8))
        let sec = try XCTUnwrap(doc.sections?.first)
        let items = Array((sec.blocks ?? []).enumerated()).map { (index: $0.offset, block: $0.element) }
        let built = MacWikiDocPage.buildDocProse(
            items: items,
            section: sec,
            docSlug: doc.slug,
            docNumber: doc.number,
            notes: [:],
            openNote: nil,
            quoted: [],
            added: []
        )
        XCTAssertEqual(built.askRanges.count, 3, "each paragraph/bullet block keeps its own Ask range")
        let clean = MacSelectableTextView.plainText(for: built.attributed)
        XCTAssertTrue(clean.contains("Pipeline"))
        XCTAssertTrue(clean.contains("First paragraph with code."))
        XCTAssertTrue(clean.contains("• Bullet one."))
        XCTAssertTrue(clean.contains("• Bullet two."))

        // Verify per-block Ask lookup maps the second bullet back to sentence `s3`.
        let lastRange = try XCTUnwrap(built.askRanges.last)
        let hit = MacWikiDocPage.askRequest(at: lastRange.range.location, in: built.askRanges)
        XCTAssertEqual(hit?.sentences.first?.id, "s3")

        let articleJSON = """
        {
          "topic": { "slug": "selection", "title": "Selection" },
          "part": 0,
          "blocks": [
            { "heading": "Part One", "sentences": [{ "text": "Alpha line.", "notes": [] }] },
            { "heading": "Part Two", "sentences": [{ "text": "Beta **bold** line.", "notes": [] }] }
          ],
          "footnotes": []
        }
        """
        let article = try JSONDecoder().decode(WikiArticle.self, from: Data(articleJSON.utf8))
        let articleAttr = MacWikiArticlePage.buildArticleProse(blocks: article.blocks, open: nil)
        let articleText = MacSelectableTextView.plainText(for: articleAttr)
        XCTAssertTrue(articleText.contains("Part One"))
        XCTAssertTrue(articleText.contains("Alpha line."))
        XCTAssertTrue(articleText.contains("Part Two"))
        XCTAssertTrue(articleText.contains("Beta bold line."))
    }

    func testInlineFileChipDoesNotSwallowSurroundingProseOrBoldRuns() throws {
        let seg = ProseSegment(
            text: "**在 [release.yml](.github/workflows/release.yml) 中并行化 / 缓存 `android-build`：**目前它只恢复依赖。",
            role: .body,
            markdown: true,
            codeBackground: true
        )
        let built = SelectableText.buildAttributedString(segments: [seg], defaultInk: .transcript)
        var fileChipTexts: [String] = []
        var codeChipTexts: [String] = []
        built.enumerateAttribute(.orbitProseChip, in: NSRange(location: 0, length: built.length), options: []) { value, range, _ in
            guard let chip = value as? MacProseChipAttr else { return }
            let clean = MacSelectableTextView.plainText(for: built.attributedSubstring(from: range))
            if chip.kind == .file { fileChipTexts.append(clean) }
            if chip.kind == .code { codeChipTexts.append(clean) }
        }
        XCTAssertEqual(fileChipTexts, ["release.yml"], "file chip must wrap only the link label, never surrounding prose")
        XCTAssertEqual(codeChipTexts, ["android-build"])
    }

    func testConsecutiveHeadingsUseCompactGapSemiboldWeightAndTableBold() throws {
        let md = """
        ## app55 半小时同步（15:32 SGT）

        ### 就绪元数据：两个 mapping 腿前进了

        Body line
        """
        let (_, host) = hostView(MarkdownView(source: md))
        let tv = try XCTUnwrap(findSelectableViews(in: host).first)
        let storage = try XCTUnwrap(tv.textStorage)
        let text = storage.string as NSString

        let h2Range = text.range(of: "app55")
        let h3CjkRange = text.range(of: "就绪元数据")
        let h3LatinRange = text.range(of: "mapping")
        XCTAssertNotEqual(h2Range.location, NSNotFound)
        XCTAssertNotEqual(h3CjkRange.location, NSNotFound)
        XCTAssertNotEqual(h3LatinRange.location, NSNotFound)

        let h2Font = try XCTUnwrap(storage.attribute(.font, at: h2Range.location, effectiveRange: nil) as? NSFont)
        let h3CjkFont = try XCTUnwrap(storage.attribute(.font, at: h3CjkRange.location, effectiveRange: nil) as? NSFont)
        let h3LatinFont = try XCTUnwrap(storage.attribute(.font, at: h3LatinRange.location, effectiveRange: nil) as? NSFont)
        XCTAssertEqual(h2Font, NSFont.orbitHeading(2, weight: .semibold))
        XCTAssertEqual(h3LatinFont, NSFont.orbitHeading(3, weight: .semibold))
        XCTAssertEqual(h3CjkFont.pointSize, NSFont.orbitHeading(3).pointSize, accuracy: 0.1)
        XCTAssertTrue(h3CjkFont.fontName.localizedCaseInsensitiveContains("Semibold") || h3CjkFont.fontName.localizedCaseInsensitiveContains("Demi"),
                      "CJK heading fallback should resolve to a semibold face, got \(h3CjkFont.fontName)")

        let h2Para = try XCTUnwrap(storage.attribute(.paragraphStyle, at: h2Range.location, effectiveRange: nil) as? NSParagraphStyle)
        let h3Para = try XCTUnwrap(storage.attribute(.paragraphStyle, at: h3CjkRange.location, effectiveRange: nil) as? NSParagraphStyle)
        XCTAssertEqual(h2Para.lineSpacing, 2, accuracy: 0.1, "headings should use tight 1.3-style line spacing")
        XCTAssertEqual(h3Para.paragraphSpacingBefore, 12, accuracy: 0.1, "consecutive headings should collapse to blockGap instead of stacking headingExtraTop")

        // Table cell bold runs use web's 700 bold weight.
        let cellBuilt = SelectableText.buildAttributedString(
            segments: [ProseSegment(text: "**user_id_mapping**", role: .tableCell, markdown: true)],
            defaultInk: .transcript
        )
        let cellFont = try XCTUnwrap(cellBuilt.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
        XCTAssertEqual(cellFont, NSFont.orbitTableCellStrong)
    }
}

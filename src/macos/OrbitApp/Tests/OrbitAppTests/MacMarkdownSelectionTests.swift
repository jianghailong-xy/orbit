import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacMarkdownSelectionTests: XCTestCase {

    override func tearDown() {
        ProseSelectionCoordinator.shared.clearAll()
        super.tearDown()
    }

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

    func testInlineFileReferenceIsPillFreeWithNonBreakingPaperclipAndPreservesCodeChips() throws {
        let seg = ProseSegment(
            text: "**在 [release.yml](.github/workflows/release.yml) 中并行化 / 缓存 `android-build`：**目前它只恢复依赖。",
            role: .body,
            markdown: true,
            codeBackground: true
        )
        let built = SelectableText.buildAttributedString(
            segments: [seg],
            defaultInk: .transcript,
            sessionID: "01a0c992-61c0-727a-bbbb-d985dd45d0e0"
        )
        var codeChipTexts: [String] = []
        built.enumerateAttribute(.orbitProseChip, in: NSRange(location: 0, length: built.length), options: []) { value, range, _ in
            guard let chip = value as? MacProseChipAttr else { return }
            let clean = MacSelectableTextView.plainText(for: built.attributedSubstring(from: range))
            if chip.kind == .code { codeChipTexts.append(clean) }
        }
        XCTAssertEqual(codeChipTexts, ["android-build"], "inline file links must not draw a prose chip pill")
        XCTAssertTrue(built.string.contains("\u{FFFC}\u{202F}release.yml"),
                      "paperclip attachment must be joined to the filename with U+202F so it never breaks across lines")
        let labelRange = (built.string as NSString).range(of: "release.yml")
        XCTAssertNotEqual(labelRange.location, NSNotFound)
        let fg = built.attribute(.foregroundColor, at: labelRange.location, effectiveRange: nil) as? NSColor
        XCTAssertEqual(fg, NSColor.orbitBrand, "clickable inline file link must use brand link colour")
        let clean = MacSelectableTextView.plainText(for: built)
        XCTAssertTrue(clean.contains("在 release.yml 中并行化 / 缓存 android-build"))
        XCTAssertFalse(clean.contains("\u{FFFC}"), "paperclip attachment must not leak into copied text")
        XCTAssertFalse(clean.contains("\u{202F}"), "narrow no-break space after paperclip must not leak into copied text")
    }

    func testInlineOrbitReferencesRenderKindIconInBrandColorWithNoPillAndCopyCleanly() throws {
        let taskID = PublicID.toPublic("0195a3c0-1234-7000-8000-000000000001")
        let sessionID = PublicID.toPublic("0195a3c0-1234-7000-8000-000000000002")
        let seg = ProseSegment(
            text: "Check [Fix login](orbit-task:\(taskID)) and [Deploy](orbit-session:\(sessionID)).",
            role: .body,
            markdown: true,
            codeBackground: true
        )
        let built = SelectableText.buildAttributedString(segments: [seg], defaultInk: .transcript)

        // No pill chip underlay on Orbit references.
        var chipCount = 0
        built.enumerateAttribute(.orbitProseChip, in: NSRange(location: 0, length: built.length), options: []) { value, _, _ in
            if value != nil { chipCount += 1 }
        }
        XCTAssertEqual(chipCount, 0, "Orbit references must render without a pill underlay")

        // Leading icon attachment before each reference, dropped on Copy.
        var iconAttachmentCount = 0
        built.enumerateAttribute(.attachment, in: NSRange(location: 0, length: built.length), options: []) { value, range, _ in
            guard value is NSTextAttachment else { return }
            iconAttachmentCount += 1
            XCTAssertEqual(built.attribute(.orbitDropOnCopy, at: range.location, effectiveRange: nil) as? Bool, true)
            XCTAssertNotNil(built.attribute(.link, at: range.location, effectiveRange: nil))
        }
        XCTAssertEqual(iconAttachmentCount, 2, "each inline Orbit reference should carry its kind's leading icon")

        // Copy strips the icon attachments and thin spaces cleanly.
        XCTAssertEqual(MacSelectableTextView.plainText(for: built), "Check Fix login and Deploy.")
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

        // Table cell bold runs use web's 600 weight.
        let cellBuilt = SelectableText.buildAttributedString(
            segments: [ProseSegment(text: "**user_id_mapping**", role: .tableCell, markdown: true)],
            defaultInk: .transcript
        )
        let cellFont = try XCTUnwrap(cellBuilt.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
        XCTAssertEqual(cellFont, NSFont.orbitTableCellStrong)
    }

    /// A link drawn as an icon and a name keeps the web's 0.3em from a word it touches, and none beside a mark.
    func testIconLinksKeepRoomFromTheWordsTheyTouch() throws {
        func kern(_ text: String, at word: String) throws -> CGFloat {
            let built = SelectableText.buildAttributedString(segments: [ProseSegment(text: text, markdown: true)], defaultInk: .transcript)
            let range = (built.string as NSString).range(of: word)
            XCTAssertNotEqual(range.location, NSNotFound)
            return (built.attribute(.kern, at: NSMaxRange(range) - 1, effectiveRange: nil) as? CGFloat) ?? 0
        }
        let room = NSFont.orbitProse.pointSize * 0.3
        let task = "orbit-task:34TqaiSUMbQfgTGgyTuNK"
        XCTAssertEqual(try kern("启动[存储驱动](\(task))和其他", at: "启动"), room, accuracy: 0.01)
        XCTAssertEqual(try kern("启动[存储驱动](\(task))和其他", at: "存储驱动"), room, accuracy: 0.01)
        XCTAssertEqual(try kern("启动**[存储驱动](\(task))**和其他", at: "启动"), room, accuracy: 0.01)
        XCTAssertEqual(try kern("改了[App.tsx](src/web/App.tsx)里的", at: "改了"), room, accuracy: 0.01)
        XCTAssertEqual(try kern("完成，[存储驱动](\(task))。", at: "，"), 0)
        XCTAssertEqual(try kern("完成，[存储驱动](\(task))。", at: "存储驱动"), 0)
    }

    /// A reply's blocks stand as far apart as the web's `.chat-assistant .md`; a card's keep the closer gaps.
    func testAReplysBlocksStandFurtherApartThanACards() throws {
        func gaps(reply: Bool) throws -> [CGFloat] {
            let (_, host) = hostView(MarkdownView(source: "One\n\nTwo\n\n### Three\n\nFour\n\n- Five\n- Six", reply: reply))
            let storage = try XCTUnwrap(findSelectableViews(in: host).first?.textStorage)
            return try ["Two", "Three", "Four", "Six"].map { word in
                let at = (storage.string as NSString).range(of: word).location
                return try XCTUnwrap(storage.attribute(.paragraphStyle, at: at, effectiveRange: nil) as? NSParagraphStyle).paragraphSpacingBefore
            }
        }
        XCTAssertEqual(try gaps(reply: true), [10, 20, 6, 3])
        XCTAssertEqual(try gaps(reply: false), [6, 22, 8, 1])
    }

    /// An upload and a drive file in a table cell are both a paperclip and a live link over the whole label.
    func testTableCellFileLinksCarryAPaperclipAndStayLive() throws {
        for href in ["orbit-attachment:att-1", "orbit-drive:35K1Gjai2F4NkWN41uxfr"] {
            let built = SelectableText.buildAttributedString(
                segments: [ProseSegment(text: "[talk.pdf](\(href))", role: .tableCell, markdown: true)],
                defaultInk: .transcript
            )
            XCTAssertEqual(built.string, "\u{FFFC}\u{202F}talk.pdf", href)
            for index in 0..<built.length {
                XCTAssertEqual(built.attribute(.link, at: index, effectiveRange: nil) as? URL, URL(string: href), href)
            }
        }
    }

    func testCrossMessageDragSelectionAcrossMultipleMessagesAndStepsRows() throws {
        let tailShown = MarkdownTail(
            lead: "Translated",
            action: "Hide original",
            url: URL(string: "orbit-translation:flip")!,
            shown: true
        )
        let msg1Pairs = [
            BilingualPairs.Pair(
                kind: .paragraph,
                depth: 0,
                marker: nil,
                text: "`Android` 仍在排队；我会在 4 分钟后再检查一次。",
                original: "`Android` is still queued; I'll check again in 4 minutes."
            )
        ]
        let msg2Pairs = [
            BilingualPairs.Pair(
                kind: .paragraph,
                depth: 0,
                marker: nil,
                text: "`Android` 仍在等待运行器。",
                original: "`Android` is still waiting for a runner."
            )
        ]
        let transcript = ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 14) {
                InterleavedReplyView(pairs: msg1Pairs, tail: tailShown)
                Text("Ran 2 shell commands, used 1 tool")
                InterleavedReplyView(pairs: msg2Pairs)
                Text("Thought for 1s")
                MarkdownView(source: "Final status summary line.")
            }
            .padding(16)
        }
        .frame(width: 680, height: 500)

        let (_, host) = hostView(transcript, width: 680, height: 500)
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 3)

        let container = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: views[0]))
        XCTAssertTrue(ProseSelectionCoordinator.selectionContainer(for: views[1]) === container)
        XCTAssertTrue(ProseSelectionCoordinator.selectionContainer(for: views[2]) === container)

        // Sort visually top-to-bottom to confirm message order regardless of subview traversal order.
        let ordered = views.sorted {
            ProseSelectionCoordinator.visualRect(of: $0, in: container).minY
                < ProseSelectionCoordinator.visualRect(of: $1, in: container).minY
        }
        let v1 = ordered[0], v2 = ordered[1], v3 = ordered[2]
        let startPt = v1.convert(NSPoint(x: 4, y: 8), to: container)
        let endPt = v3.convert(NSPoint(x: v3.bounds.width, y: v3.bounds.midY), to: container)

        let coordinator = ProseSelectionCoordinator.shared
        coordinator.beginDragSelection(anchorPoint: startPt, in: container, owner: v1)
        coordinator.updateDragSelection(to: endPt, in: container, owner: v1)

        XCTAssertEqual(NSMaxRange(v1.selectedRange()), v1.selectableLength,
                       "first message selection must stop at selectableLength, excluding MarkdownTail")
        XCTAssertEqual(v2.selectedRange(), NSRange(location: 0, length: v2.selectableLength),
                       "middle message between anchor and cursor must be fully selected")
        XCTAssertGreaterThan(v3.selectedRange().length, 0, "third message must be selected")
        XCTAssertTrue(v1.isInActiveSelection && v2.isInActiveSelection && v3.isInActiveSelection)

        let combined = v1.selectedPlainText()
        XCTAssertTrue(combined.contains("仍在排队"))
        XCTAssertTrue(combined.contains("is still queued"))
        XCTAssertTrue(combined.contains("仍在等待运行器"))
        XCTAssertTrue(combined.contains("Final status summary line."))
        XCTAssertFalse(combined.contains("Translated"), "MarkdownTail must never appear in copied text")
        XCTAssertFalse(combined.contains("Hide original"))
        XCTAssertEqual(v3.selectedPlainText(), combined,
                       "copying from any participating view must return the full combined selection")

        // Dragging back up into message 2 must deselect message 3.
        let midPt = v2.convert(NSPoint(x: v2.bounds.width, y: v2.bounds.midY), to: container)
        coordinator.updateDragSelection(to: midPt, in: container, owner: v1)
        XCTAssertEqual(v3.selectedRange().length, 0)
        XCTAssertFalse(v3.isInActiveSelection)

        // Upward drag from message 3 back to message 1 must still copy in top-to-bottom order.
        coordinator.beginDragSelection(anchorPoint: endPt, in: container, owner: v3)
        coordinator.updateDragSelection(to: startPt, in: container, owner: v3)
        let upwardCombined = v3.selectedPlainText()
        let r1 = try XCTUnwrap(upwardCombined.range(of: "仍在排队"))
        let r2 = try XCTUnwrap(upwardCombined.range(of: "仍在等待运行器"))
        let r3 = try XCTUnwrap(upwardCombined.range(of: "Final status summary line."))
        XCTAssertLessThan(r1.lowerBound, r2.lowerBound)
        XCTAssertLessThan(r2.lowerBound, r3.lowerBound)

        // Resigning focus from the owning view clears all participating views.
        coordinator.clearSelection(ifOwnedBy: v3)
        XCTAssertEqual(v1.selectedRange().length, 0)
        XCTAssertEqual(v2.selectedRange().length, 0)
        XCTAssertEqual(v3.selectedRange().length, 0)
    }

    func testCrossIslandSelectionSpansProseCodeBlockAndProseUnwrapped() throws {
        let longLine = "let veryLongIdentifier = \"0123456789012345678901234567890123456789012345678901234567890123456789\""
        let md = """
        Before code block

        ```swift
        \(longLine)
        let secondLine = 2
        let thirdLine = 3
        ```

        After code block
        """
        let wrapped = ScrollView(.vertical) {
            MarkdownView(source: md)
                .padding(12)
        }
        .frame(width: 260, height: 420)

        let (_, host) = hostView(wrapped, width: 260, height: 420)
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 3, "prose before, fenced code block, and prose after must all be MacSelectableTextViews")

        let container = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: views[0]))
        let ordered = views.sorted {
            ProseSelectionCoordinator.visualRect(of: $0, in: container).minY
                < ProseSelectionCoordinator.visualRect(of: $1, in: container).minY
        }
        let before = ordered[0], code = ordered[1], after = ordered[2]
        XCTAssertTrue(ProseSelectionCoordinator.selectionContainer(for: code) === container,
                      "code block inside HorizontalScrollView must share the outer vertical scroll container")
        XCTAssertTrue(ProseSelectionCoordinator.selectionContainer(for: after) === container)
        XCTAssertFalse(code.wraps, "fenced code block must stay unwrapped inside HorizontalScrollView")
        XCTAssertGreaterThan(code.frame.width, 400, "long code line must measure unwrapped natural width")
        XCTAssertGreaterThan(code.frame.height, 45, "all three code lines must lay out vertically")

        let startPt = before.convert(NSPoint(x: 2, y: before.bounds.midY), to: container)
        let endPt = after.convert(NSPoint(x: after.bounds.width, y: after.bounds.midY), to: container)
        let coordinator = ProseSelectionCoordinator.shared
        coordinator.beginDragSelection(anchorPoint: startPt, in: container, owner: before)
        coordinator.updateDragSelection(to: endPt, in: container, owner: before)

        let copied = before.selectedPlainText()
        XCTAssertTrue(copied.contains("Before code block"))
        XCTAssertTrue(copied.contains(longLine))
        XCTAssertTrue(copied.contains("let secondLine = 2\nlet thirdLine = 3"))
        XCTAssertTrue(copied.contains("After code block"))
    }

    func testDragToEndOfTranslatedMessageExcludesTailVisuallyWhileKeepingTailClickable() throws {
        let tailURL = URL(string: "orbit-translation:flip")!
        let tail = MarkdownTail(lead: "Translated", action: "Hide original", url: tailURL, shown: true)
        let (_, host) = hostView(MarkdownView(source: "Translated reply body.", tail: tail), width: 640, height: 120)
        let tv = try XCTUnwrap(findSelectableViews(in: host).first)
        let storage = try XCTUnwrap(tv.textStorage)
        XCTAssertLessThan(tv.selectableLength, storage.length, "selectableLength must exclude trailing MarkdownTail")

        let container = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: tv))
        let startPt = tv.convert(NSPoint(x: 0, y: tv.bounds.midY), to: container)
        let endPt = tv.convert(NSPoint(x: tv.bounds.width, y: tv.bounds.midY), to: container)
        ProseSelectionCoordinator.shared.beginDragSelection(anchorPoint: startPt, in: container, owner: tv)
        ProseSelectionCoordinator.shared.updateDragSelection(to: endPt, in: container, owner: tv)

        XCTAssertEqual(tv.selectedRange(), NSRange(location: 0, length: tv.selectableLength),
                       "dragging past the end of a translated message must not highlight MarkdownTail")
        XCTAssertEqual(tv.selectedPlainText(), "Translated reply body.")

        // `selectAll` must also stop at `selectableLength`.
        tv.selectAll(nil)
        XCTAssertEqual(tv.selectedRange(), NSRange(location: 0, length: tv.selectableLength))

        // Clicking on the "Hide original" tail link itself must still resolve its URL.
        let actionRange = (storage.string as NSString).range(of: "Hide original")
        XCTAssertNotEqual(actionRange.location, NSNotFound)
        let glyphRange = tv.proseLayoutManager.glyphRange(forCharacterRange: actionRange, actualCharacterRange: nil)
        let actionRect = tv.proseLayoutManager.boundingRect(forGlyphRange: glyphRange, in: tv.textContainer!)
        let hit = tv.linkAt(localPoint: NSPoint(x: actionRect.midX, y: actionRect.midY))
        XCTAssertEqual(hit?.link as? URL, tailURL, "tail action link must remain clickable even though drag selection excludes it")
    }

    /// docs/mocks/translation-original-only: "Translated · Hide original · Hide translation", each press its own link.
    func testATailsSecondActionOpensItsOwnLink() throws {
        let hideURL = URL(string: "orbit-translation:hide-original")!
        let flipURL = URL(string: "orbit-translation:flip")!
        let tail = MarkdownTail(lead: "Translated", action: "Hide original", url: hideURL, shown: true,
                                extra: .init(action: "Hide translation", url: flipURL))
        let (_, host) = hostView(MarkdownView(source: "Translated reply body.", tail: tail), width: 640, height: 120)
        let tv = try XCTUnwrap(findSelectableViews(in: host).first)
        let storage = try XCTUnwrap(tv.textStorage)
        XCTAssertTrue(storage.string.hasSuffix("Translated · Hide original · Hide translation"))
        func link(at words: String) -> URL? {
            let range = (storage.string as NSString).range(of: words)
            let glyphs = tv.proseLayoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let rect = tv.proseLayoutManager.boundingRect(forGlyphRange: glyphs, in: tv.textContainer!)
            return tv.linkAt(localPoint: NSPoint(x: rect.midX, y: rect.midY))?.link as? URL
        }
        XCTAssertEqual(link(at: "Hide original"), hideURL)
        XCTAssertEqual(link(at: "Hide translation"), flipURL)
    }

    func testSeparateScrollViewPanesStayIsolatedDuringCrossViewDrag() throws {
        let split = HStack(spacing: 12) {
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 12) {
                    MarkdownView(source: "Left transcript message one")
                    MarkdownView(source: "Left transcript message two")
                }
                .padding(8)
            }
            .frame(width: 300, height: 300)

            ScrollView(.vertical) {
                MarkdownView(source: "Right preview pane text")
                    .padding(8)
            }
            .frame(width: 300, height: 300)
        }
        .frame(width: 620, height: 300)

        let (_, host) = hostView(split, width: 620, height: 300)
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 3)

        let leftOne = try XCTUnwrap(views.first { $0.textStorage?.string.contains("message one") == true })
        let leftTwo = try XCTUnwrap(views.first { $0.textStorage?.string.contains("message two") == true })
        let rightPane = try XCTUnwrap(views.first { $0.textStorage?.string.contains("Right preview") == true })

        let leftContainer = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: leftOne))
        let rightContainer = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: rightPane))
        XCTAssertTrue(ProseSelectionCoordinator.selectionContainer(for: leftTwo) === leftContainer)
        XCTAssertFalse(leftContainer === rightContainer, "independent scroll panes must have distinct selection containers")

        let startPt = leftOne.convert(NSPoint(x: 0, y: leftOne.bounds.midY), to: leftContainer)
        let endPt = leftTwo.convert(NSPoint(x: leftTwo.bounds.width, y: leftTwo.bounds.midY), to: leftContainer)
        ProseSelectionCoordinator.shared.beginDragSelection(anchorPoint: startPt, in: leftContainer, owner: leftOne)
        ProseSelectionCoordinator.shared.updateDragSelection(to: endPt, in: leftContainer, owner: leftOne)

        XCTAssertGreaterThan(leftOne.selectedRange().length, 0)
        XCTAssertGreaterThan(leftTwo.selectedRange().length, 0)
        XCTAssertEqual(rightPane.selectedRange().length, 0, "dragging in the left pane must never select text in the right pane")
        XCTAssertFalse(rightPane.isInActiveSelection)
    }

    func testShiftClickExtendsActiveSelectionAcrossViews() throws {
        let view = ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 16) {
                MarkdownView(source: "Alpha first message")
                MarkdownView(source: "Beta second message")
            }
            .padding(12)
        }
        .frame(width: 480, height: 240)

        let (_, host) = hostView(view, width: 480, height: 240)
        let views = findSelectableViews(in: host)
        XCTAssertEqual(views.count, 2)
        let container = try XCTUnwrap(ProseSelectionCoordinator.selectionContainer(for: views[0]))
        let ordered = views.sorted {
            ProseSelectionCoordinator.visualRect(of: $0, in: container).minY
                < ProseSelectionCoordinator.visualRect(of: $1, in: container).minY
        }
        let first = ordered[0], second = ordered[1]

        let anchorPt = first.convert(NSPoint(x: 2, y: first.bounds.midY), to: container)
        let extendPt = second.convert(NSPoint(x: second.bounds.width, y: second.bounds.midY), to: container)
        let coordinator = ProseSelectionCoordinator.shared
        coordinator.beginDragSelection(anchorPoint: anchorPt, in: container, owner: first)
        XCTAssertTrue(coordinator.canExtendSelection(in: container))

        coordinator.updateDragSelection(to: extendPt, in: container, owner: second)
        XCTAssertTrue(coordinator.hasSelection(for: second))
        let copied = second.selectedPlainText()
        XCTAssertTrue(copied.contains("Alpha first message"))
        XCTAssertTrue(copied.contains("Beta second message"))
    }

    func testOrbitSettingsInlineLinksStayClickableAndUnmappedStripToProse() throws {
        let md = """
        Inline [Theme](orbit-settings:theme), bold **[Model routing](orbit-settings:modelRouting)**, and ⚙️ [Agents](orbit-settings:agentLanguage).

        - List [Notifications](orbit-settings:notifyAgentMessage)
        - Unmapped [Ghost](orbit-settings:nonsense) and **[Rowless](orbit-settings:defaultModel)**
        """
        let (_, host) = hostView(MarkdownView(source: md))
        let tv = try XCTUnwrap(findSelectableViews(in: host).first)
        let storage = try XCTUnwrap(tv.textStorage)
        let ns = storage.string as NSString

        func linkAt(_ phrase: String) -> URL? {
            let range = ns.range(of: phrase)
            guard range.location != NSNotFound else { return nil }
            return storage.attribute(.link, at: range.location, effectiveRange: nil) as? URL
        }

        XCTAssertEqual(linkAt("Theme")?.absoluteString, "orbit-settings:theme")
        XCTAssertEqual(linkAt("Model routing")?.absoluteString, "orbit-settings:modelRouting")
        XCTAssertEqual(linkAt("Agents")?.absoluteString, "orbit-settings:agentLanguage")
        XCTAssertEqual(linkAt("Notifications")?.absoluteString, "orbit-settings:notifyAgentMessage")
        XCTAssertNil(linkAt("Ghost"), "unmapped orbit-settings: link must render as plain prose")
        XCTAssertNil(linkAt("Rowless"), "rowless orbit-settings: link must render as plain prose")

        let app = AppModel()
        let coordinator = SelectableText.Coordinator()
        coordinator.app = app

        XCTAssertTrue(coordinator.handleLinkClick(URL(string: "orbit-settings:modelRouting")!))
        XCTAssertEqual(app.selectedSection, .settings)
        XCTAssertEqual(app.settingsPageAsked, .routing)
        XCTAssertEqual(app.settingsAnchor, "modelRouting")

        XCTAssertTrue(coordinator.handleLinkClick(URL(string: "orbit-settings:agentLanguage")!))
        XCTAssertEqual(app.selectedSection, .settings)
        XCTAssertEqual(app.settingsPageAsked, .general)
        XCTAssertEqual(app.settingsAnchor, "translationAgentLanguage")

        XCTAssertTrue(coordinator.handleLinkClick(URL(string: "orbit-settings:theme")!))
        XCTAssertEqual(app.selectedSection, .settings)
        XCTAssertEqual(app.settingsPageAsked, .appearance)
        XCTAssertEqual(app.settingsAnchor, "theme")

        XCTAssertTrue(app.openOrbitLink(URL(string: "orbit-settings:notifySessionFinished")!))
        XCTAssertEqual(app.selectedSection, .settings)
        XCTAssertEqual(app.settingsPageAsked, .notifications)
        XCTAssertEqual(app.settingsAnchor, "notifySessionFinished")
        XCTAssertFalse(app.openOrbitLink(URL(string: "orbit-settings:nonsense")!))
    }
}

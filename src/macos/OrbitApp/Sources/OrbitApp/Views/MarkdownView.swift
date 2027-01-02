import SwiftUI
import Foundation
import OrbitKit

/// Renders a Markdown string as stacked block elements — headings, paragraphs, lists, fenced
/// code, blockquotes and rules. Block structure comes from OrbitKit's `parseMarkdownBlocks`
/// (unit-tested); inline spans (bold/italic/code/links) stay AttributedString's job via
/// `inlineMarkdown`. Mirrors the web Transcript's `.md` renderer.
///
/// Inherited `.font`/`.foregroundStyle` from the call site propagate to paragraph/list text;
/// headings and code blocks set their own font and override it deliberately.
struct MarkdownView: View, Equatable {
    let source: String
    // iOS selectable-leaf styling (see SelectableText): the base role + ink the prose blocks render
    // with, so the same shared renderer reads as the assistant reply here and as the muted "aside" in
    // the thinking block. macOS ignores both — it keeps inheriting `.font`/`.foregroundStyle` from the
    // call site. Defaults are the assistant reply.
    var base: ProseRole = .body
    var ink: ProseInk = .transcript
    /// Take the whole offered width (the assistant's full-width document) or hug the content. The user
    /// bubble hugs: its tinted background sizes to the text, so a prose column pinned to
    /// `maxWidth: .infinity` would stretch that background across the entire row.
    var fillWidth: Bool = true
    /// Inside the person's own bubble, where a link to this deployment's objects is drawn as a card
    /// in the bubble. The bubble is then padded 5pt for the card's sake — a card fills its width —
    /// so this renderer gives the words back the rest of their own inset, and the gap between a card
    /// and the words beside it is the bubble's usual block gap.
    var inBubble: Bool = false
    /// Words drawn at the end of the last line, e.g. a translated reply's flip.
    var tail: MarkdownTail? = nil
    /// The agent's reply in a conversation. On the Mac its blocks stand further apart than a card's, as the web's
    /// `.chat-assistant .md` does; the phones draw both alike.
    var reply: Bool = false

    /// `@Environment` can't take part in the synthesized `Equatable` (SwiftUI's `Environment` isn't
    /// one), and `StreamingProse` compares this view to skip a re-parse — so the two are written out:
    /// everything that changes what is drawn, and nothing that merely lets it be drawn.
    static func == (lhs: MarkdownView, rhs: MarkdownView) -> Bool {
        lhs.source == rhs.source && lhs.base == rhs.base && lhs.ink == rhs.ink
            && lhs.fillWidth == rhs.fillWidth && lhs.inBubble == rhs.inBubble && lhs.tail == rhs.tail
            && lhs.reply == rhs.reply
    }

    /// The links a message is showing as cards, from the app's one card store. Nil outside the app's
    /// signed-in screens (a preview, a test), where a link stays the link it is.
    @Environment(AppModel.self) private var app: AppModel?
    private var cards: OrbitLinkCards? { app?.linkCards }
    /// The tasks this conversation's create rows already draw: a lone link to one stays a link.
    @Environment(\.createdLinkKeys) private var createdLinkKeys

    var body: some View {
        // No length cap (capping only dropped formatting on long messages — the historic freezes
        // were scroll mechanics, not parsing). But do NOT parse unconditionally either: a row's
        // body re-evaluates whenever anything it observes republishes (~5×/sec during a streaming
        // turn, plus whole-tree diffs), and `parseMarkdownBlocks` builds a full swift-markdown AST
        // per call — on iPhone that repeated re-parse was a top battery/heat hotspot. The cache
        // keys on the exact source string, so re-evaluations of unchanged text cost a hash lookup.
        // A streaming row reaches here only with its *completed-block* prefix (StreamingProse feeds
        // the growing tail to a plain Text), and that prefix changes only when a block completes — a
        // few times a second, not every publish — so the cache still holds a handful of entries.
        let blocks = orbitRenderBlocks(source, cards: cards, shown: createdLinkKeys)
        let hasCards = blocks.hasOrbitCard
        // A card is the width of the column, so a bubble holding one hands the extra width back to
        // the words: their own inset (below) plus this gap is the block gap the rest of the renderer
        // uses, and a card then stands closer to the bubble's edge than the text beside it.
        #if os(macOS)
        let spacing: CGFloat = inBubble && hasCards ? 5 : (reply ? 10 : 12)
        #else
        let spacing: CGFloat = inBubble && hasCards ? 5 : 10
        #endif
        // The inset the words take back in that bubble, and nothing at all outside one.
        let inset = inBubble && hasCards
        // Coalesce each run of flowable prose (headings, paragraphs, lists — and on macOS,
        // blockquotes too) into ONE SelectableText so drag/long-press selection spans across
        // headings, paragraphs, and nested list items in one gesture. Code blocks, tables, images,
        // rules, and Orbit/file cards stay as selection islands between the prose runs; inter-block
        // gaps within a run are baked into each segment's `spacingBefore`.
        let groups = proseGroups(blocks, base: base, reply: reply)
        // The tail ends the last run of prose when the text ends in one; otherwise its own line.
        let tailInline: Bool = {
            guard tail != nil, case .prose? = groups.last else { return false }
            return true
        }()
        let content = VStack(alignment: .leading, spacing: spacing) {
            ForEach(groups.indices, id: \.self) { i in
                switch groups[i] {
                case .prose(let segments):
                    let startsHeading: Bool = { if case .heading? = segments.first?.role { return true }; return false }()
                    let endsHeading: Bool = { if case .heading? = segments.last?.role { return true }; return false }()
                    #if os(macOS)
                    let headingTop: CGFloat = 10
                    #else
                    let headingTop: CGFloat = 6
                    #endif
                    SelectableText(segments: segments, ink: ink, fillWidth: fillWidth,
                                   tail: tailInline && i == groups.count - 1 ? tail : nil)
                        .frame(maxWidth: fillWidth ? .infinity : nil, alignment: .leading)
                        // A heading beside a table or a code block keeps the gaps it has beside a paragraph.
                        .padding(.top, startsHeading && i > 0 ? headingTop : 0)
                        .padding(.bottom, endsHeading && i < groups.count - 1 ? -4 : 0)
                        .modifier(BubbleProseInset(active: inset))
                case .block(let block):
                    MarkdownBlockView(block: block, base: base, ink: ink, fillWidth: fillWidth)
                        .modifier(BubbleProseInset(active: inset))
                case .card(let ref):
                    OrbitLinkCardView(ref: ref, inBubble: inBubble)
                case .taskList(let refs):
                    OrbitLinkTaskListView(refs: refs, inBubble: inBubble)
                case .settings(let place):
                    SettingsLinkCardView(place: place)
                case .file(let ref):
                    MarkdownFileLinkView(ref: ref)
                        .modifier(BubbleProseInset(active: inset))
                case .document(let id, let label):
                    DriveLinkCard(entryID: id, label: label)
                }
            }
            if let tail, !tailInline {
                tail.text.frame(maxWidth: .infinity, alignment: .leading).tailTint(tail)
            }
        }
        content
            .frame(maxWidth: fillWidth ? .infinity : nil, alignment: .leading)
            // The links this message is showing, told to the one store that reads them: everything
            // new goes out in a single batch for the whole transcript, and a link already answered
            // costs nothing. Rows are lazy, so this is the links actually on screen.
            .task(id: blocks.orbitCardKeys) { cards?.note(blocks.orbitCards) }
    }
}

enum MarkdownRenderBlock: Equatable {
    case markdown(MarkdownBlock)
    case card(OrbitLinkRef)
    /// Two or more task cards in a row, drawn as one task list (`OrbitLinkPlacement.taskRuns`).
    case taskList([OrbitLinkRef])
    case file(MarkdownFileRef)
    case settings(SettingPlace)
    /// A drive file a reply links (`orbit-document:<id>`), drawn as that file (docs/mocks/drive, 01-ios ⑮).
    case document(entryID: String, label: String)
}

private struct OrbitRenderCacheKey: Hashable {
    let source: String
    let host: String?
    let shown: Set<String>
}

@MainActor private var orbitRenderBlockCache: [OrbitRenderCacheKey: [MarkdownRenderBlock]] = [:]
@MainActor private var orbitRenderBlockPreviousCache: [OrbitRenderCacheKey: [MarkdownRenderBlock]] = [:]

/// A message's blocks, with every Orbit link that stands for itself replaced by the card drawn in
/// its place (`OrbitLinkPlacement`), and source-file links replaced by a file card. Shared by the two
/// things that have to agree about it: this renderer, and the person's bubble, which stretches to
/// the row when it contains an object card or a file card.
/// `shown`: the objects a create row above already draws (`OrbitLinkPlacement.place`).
@MainActor func orbitRenderBlocks(_ source: String, cards: OrbitLinkCards?, shown: Set<String> = []) -> [MarkdownRenderBlock] {
    let key = OrbitRenderCacheKey(source: source, host: cards?.host, shown: shown)
    if let hit = orbitRenderBlockCache[key] { return hit }
    if let hit = orbitRenderBlockPreviousCache[key] {
        if orbitRenderBlockCache.count >= 512 {
            orbitRenderBlockPreviousCache = orbitRenderBlockCache
            orbitRenderBlockCache.removeAll(keepingCapacity: true)
        }
        orbitRenderBlockCache[key] = hit
        return hit
    }
    if orbitRenderBlockCache.count >= 512 {
        orbitRenderBlockPreviousCache = orbitRenderBlockCache
        orbitRenderBlockCache.removeAll(keepingCapacity: true)
    }
    let blocks = cachedMarkdownBlocks(source)
    let placed: [OrbitRenderBlock]
    if let cards {
        placed = OrbitLinkPlacement.place(blocks, host: cards.host, shown: shown)
    } else {
        placed = blocks.map { .markdown($0) }
    }
    let split = placed.flatMap { rendered -> [MarkdownRenderBlock] in
        switch rendered {
        case .card(let ref): return [.card(ref)]
        case .settings(let place): return [.settings(place)]
        case .markdown(let block): return splitDocumentLinks(in: block)
        }
    }
    // Two or more task cards in a row are one list (docs/mocks/task-link-card/board.png, B).
    let result = OrbitLinkPlacement.taskRuns(split) { block -> OrbitLinkRef? in
        if case .card(let ref) = block, ref.kind == .task { return ref }
        return nil
    }.map { run -> MarkdownRenderBlock in
        switch run {
        case .item(let block): return block
        case .tasks(let refs): return .taskList(refs)
        }
    }
    orbitRenderBlockCache[key] = result
    return result
}

extension Array where Element == MarkdownRenderBlock {
    /// Whether this message is showing any card at all — which is what stretches the bubble it is in.
    var hasOrbitCard: Bool {
        contains { block in
            if case .card = block { return true }
            if case .taskList = block { return true }
            if case .file = block { return true }
            if case .settings = block { return true }
            if case .document = block { return true }
            return false
        }
    }

    var orbitCards: [OrbitLinkRef] {
        flatMap { block -> [OrbitLinkRef] in
            if case .card(let ref) = block { return [ref] }
            if case .taskList(let refs) = block { return refs }
            return []
        }
    }

    /// What a re-render keys on: which links the message shows, not the words around them.
    var orbitCardKeys: [String] { orbitCards.map(\.target.key) }
}

/// Split a paragraph around its links to drive files, each drawn as the file it names; the words between go on to
/// the file-link split below.
private func splitDocumentLinks(in block: MarkdownBlock) -> [MarkdownRenderBlock] {
    guard case .paragraph(let text) = block else { return splitFileLinks(in: block) }
    let matches = DriveLogic.linkMatches(in: text)
    guard !matches.isEmpty else { return splitFileLinks(in: block) }
    var result: [MarkdownRenderBlock] = []
    var cursor = text.startIndex
    func prose(_ piece: String) {
        let trimmed = piece.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.allSatisfy({ $0.isWhitespace || "，。；：、,.;:!?!?".contains($0) }) else { return }
        result += splitFileLinks(in: .paragraph(text: trimmed))
    }
    for match in matches {
        prose(String(text[cursor..<match.range.lowerBound]))
        result.append(.document(entryID: match.entryID, label: match.label))
        cursor = match.range.upperBound
    }
    prose(String(text[cursor...]))
    return result
}

/// Split a paragraph around Markdown links that belong as standalone file cards: uploaded
/// attachments (`orbit-attachment:`, which may decode to images or folder bundles), image paths,
/// and standalone file links that occupy a paragraph on their own. Non-image source-file links
/// embedded inline inside surrounding prose stay in the paragraph so they never break a sentence
/// or an enclosing bold span — on macOS `ProseChips` renders them as compact inline paperclip chips.
private func splitFileLinks(in block: MarkdownBlock) -> [MarkdownRenderBlock] {
    guard case .paragraph(let text) = block else { return [.markdown(block)] }
    let matches = MarkdownFileRef.matches(in: text)
    guard !matches.isEmpty else { return [.markdown(block)] }

    let standalone = isOnlyFileLinks(text, matches: matches)
    let cardMatches = matches.filter { match in
        standalone || match.ref.isImage || match.ref.isHTML || AttachmentLink.attachmentID(source: match.ref.href) != nil
    }
    guard !cardMatches.isEmpty else { return [.markdown(block)] }

    var result: [MarkdownRenderBlock] = []
    var cursor = text.startIndex
    for match in cardMatches {
        let before = String(text[cursor..<match.range.lowerBound])
        appendFileProse(&result, before)
        result.append(.file(match.ref))
        cursor = match.range.upperBound
    }
    appendFileProse(&result, String(text[cursor...]))
    return result
}

private func isOnlyFileLinks(_ text: String, matches: [MarkdownFileRef.Match]) -> Bool {
    var cursor = text.startIndex
    for match in matches {
        if !isTrivialFileProse(text[cursor..<match.range.lowerBound]) { return false }
        cursor = match.range.upperBound
    }
    return isTrivialFileProse(text[cursor...])
}

private func isTrivialFileProse(_ slice: Substring) -> Bool {
    let trimmed = slice.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty || trimmed.allSatisfy { $0.isWhitespace || "，。；：、,.;:!?!?".contains($0) }
}

private func appendFileProse(_ result: inout [MarkdownRenderBlock], _ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !isTrivialFileProse(trimmed[...]) else {
        return
    }
    result.append(.markdown(.paragraph(text: trimmed)))
}

/// The inset the words keep inside the person's bubble. The bubble is padded 5pt for the card's sake
/// — a card fills its width, where the words hug theirs — so the words take back the difference:
/// 12pt from the sides and 8pt from the top and bottom, exactly what they had before.
private struct BubbleProseInset: ViewModifier {
    let active: Bool

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, active ? 7 : 0)
            .padding(.vertical, active ? 3 : 0)
    }
}

/// A render unit for both iOS and macOS `MarkdownView`: either a `.prose` run of flowable blocks
/// merged into one `SelectableText`, or a standalone `.block` (code/table/image/rule — plus quote
/// on iOS) that renders on its own, or a `.card`/`.file`/`.settings`/`.document` island.
private enum ProseGroup {
    case prose([ProseSegment])
    case block(MarkdownBlock)
    case card(OrbitLinkRef)
    case taskList([OrbitLinkRef])
    case file(MarkdownFileRef)
    case settings(SettingPlace)
    case document(entryID: String, label: String)
}

/// Fold a block list into render groups: maximal runs of flowable prose (headings, paragraphs,
/// lists — and on macOS, blockquotes too) collapse into one `.prose` (`SelectableText`, one
/// selection domain), while code/table/image/rule and cards/files stay standalone islands.
private func proseGroups(_ blocks: [MarkdownRenderBlock], base: ProseRole, reply: Bool) -> [ProseGroup] {
    #if os(macOS)
    // The web's `.md` gaps on its 1.6 line: 6 between blocks (`p`/`ul` margins) and 2 between list items, which
    // on SelectableText's line box (about 1 pt taller than the web's) are 6 and 1 — measured on the transcript
    // and the run card, parity run 48499033717 (task 35BppJGi); main's 12 and 9 drew them 6–8 pt apart.
    // The heading gaps keep main's totals: 22 above a heading, 8 under it.
    // A reply has the web's `.chat-assistant .md` gaps: 10 between blocks, 4 between items (3 here, as above), 20 above
    // a heading and 6 under it.
    let blockGap: CGFloat = reply ? 10 : 6
    let itemGap: CGFloat = reply ? 3 : 1
    let headingExtraTop: CGFloat = reply ? 10 : 16
    let headingBottomTighten: CGFloat = reply ? -4 : 2
    // A heading right after another heading: the web's 12 px heading `margin-top` (main cf46f47995), which main
    // drew as its blockGap of 12; the 6 above is the paragraph gap only.
    let headingAfterHeadingGap: CGFloat = reply ? 20 : 12
    let headingCodeBackground = true
    #else
    let blockGap: CGFloat = 10
    let itemGap: CGFloat = 7
    let headingExtraTop: CGFloat = 6
    let headingBottomTighten: CGFloat = -4
    let headingAfterHeadingGap: CGFloat = blockGap
    let headingCodeBackground = false
    #endif

    var groups: [ProseGroup] = []
    var pending: [ProseSegment] = []
    var previousWasHeading = false
    func flush() {
        if !pending.isEmpty {
            groups.append(.prose(pending))
            pending = []
        }
        previousWasHeading = false
    }
    func standardGap() -> CGFloat {
        guard !pending.isEmpty else { return 0 }
        return previousWasHeading ? max(0, blockGap + headingBottomTighten) : blockGap
    }
    for rendered in blocks {
        if case .card(let ref) = rendered {
            flush()
            groups.append(.card(ref))
            continue
        }
        if case .taskList(let refs) = rendered {
            flush()
            groups.append(.taskList(refs))
            continue
        }
        if case .file(let ref) = rendered {
            flush()
            groups.append(.file(ref))
            continue
        }
        if case .settings(let place) = rendered {
            flush()
            groups.append(.settings(place))
            continue
        }
        if case .document(let id, let label) = rendered {
            flush()
            groups.append(.document(entryID: id, label: label))
            continue
        }
        guard case .markdown(let block) = rendered else { continue }
        switch block {
        case .heading(let level, let text):
            // A heading immediately after another heading (e.g. `##` then `###`) collapses to web's
            // 12px `margin-top` (`headingAfterHeadingGap`) rather than stacking `headingExtraTop` on top of it.
            let gap: CGFloat = pending.isEmpty ? 0 : (previousWasHeading ? headingAfterHeadingGap : blockGap + headingExtraTop)
            pending.append(ProseSegment(text: text, role: .heading(level), markdown: true,
                                        codeBackground: headingCodeBackground, spacingBefore: gap))
            previousWasHeading = true
        case .paragraph(let text):
            pending.append(ProseSegment(text: text, role: base, markdown: true,
                                        spacingBefore: standardGap()))
            previousWasHeading = false
        case .list(let items):
            for (i, item) in items.enumerated() {
                let gap: CGFloat = pending.isEmpty ? 0 : (i == 0 ? standardGap() : itemGap)
                pending.append(ProseSegment(text: item.text, role: base, markdown: true,
                                            leadingMarker: listMarker(item), markerSymbol: listMarkerSymbol(item),
                                            indent: item.indent, alignWithPreviousMarker: item.continuation,
                                            spacingBefore: gap))
                previousWasHeading = false
            }
        case .quote(let text):
            #if os(macOS)
            pending.append(ProseSegment(text: text, role: base, ink: .secondary, markdown: true,
                                        isQuote: true, spacingBefore: standardGap()))
            previousWasHeading = false
            #else
            flush()
            groups.append(.block(block))
            #endif
        case .code, .table, .rule, .image:
            flush()
            groups.append(.block(block))
        }
    }
    flush()
    return groups
}

/// A list item's text marker — an ordered item's source number, or a bullet. Nil for a continuation
/// paragraph or a task item's bullet (whose slot the checkbox takes); an ordered task item keeps its
/// number *beside* the box, the way web draws both the `<ol>` marker and the `<input>`.
private func listMarker(_ item: MarkdownListItem) -> String? {
    if item.continuation { return nil }
    if item.ordered { return "\(item.number ?? 1)." }
    return item.checkbox == nil ? "•" : nil
}

/// The SF Symbol a GFM task item draws in place of that marker, mirroring the real (disabled)
/// `<input type="checkbox">` web's remark-gfm renders — the app's own checkbox glyphs (see
/// `ApprovalCards`). `nil` for an ordinary item, which keeps `listMarker`.
private func listMarkerSymbol(_ item: MarkdownListItem) -> String? {
    guard let checked = item.checkbox else { return nil }
    return checked ? "checkmark.square.fill" : "square"
}

/// Two-generation parse cache backing `MarkdownView` (main-actor only, like the view bodies that
/// call it). Rotating `current` into `previous` instead of wiping on overflow keeps active
/// on-screen rows warm without a full-viewport re-parse spike.
@MainActor private var markdownBlockCache: [String: [MarkdownBlock]] = [:]
@MainActor private var markdownBlockPreviousCache: [String: [MarkdownBlock]] = [:]

@MainActor private func cachedMarkdownBlocks(_ source: String) -> [MarkdownBlock] {
    if let hit = markdownBlockCache[source] { return hit }
    if let hit = markdownBlockPreviousCache[source] {
        if markdownBlockCache.count >= 512 {
            markdownBlockPreviousCache = markdownBlockCache
            markdownBlockCache.removeAll(keepingCapacity: true)
        }
        markdownBlockCache[source] = hit
        return hit
    }
    if markdownBlockCache.count >= 512 {
        markdownBlockPreviousCache = markdownBlockCache
        markdownBlockCache.removeAll(keepingCapacity: true)
    }
    let blocks = parseMarkdownBlocks(source)
    markdownBlockCache[source] = blocks
    return blocks
}

private struct MarkdownBlockView: View {
    let block: MarkdownBlock
    // iOS selectable-leaf styling threaded from MarkdownView; unused on macOS (which keeps `Text`).
    let base: ProseRole
    let ink: ProseInk
    /// `MarkdownView.fillWidth`: off in the person's bubble, where each prose block hugs its words —
    /// a block pinned to `maxWidth: .infinity` would stretch the bubble's tint across the whole row
    /// however short the message.
    var fillWidth: Bool = true
    /// Words appended to this block's last line (macOS); only a block `takesTail` gets one.
    var tail: MarkdownTail? = nil
    private var proseWidth: CGFloat? { fillWidth ? .infinity : nil }
    private var tailText: Text { tail?.text ?? Text("") }

    static func takesTail(_ block: MarkdownBlock) -> Bool {
        switch block {
        case .heading, .paragraph: return true
        case .list(let items): return !items.isEmpty
        default: return false
        }
    }

    var body: some View {
        switch block {
        // On iOS these flowable blocks are merged into one selectable text view upstream
        // (MarkdownView.proseGroups), so this view renders them only on macOS; the "island" blocks
        // below (code/table/quote/rule) can't share a text run and render here on both platforms.
        case .heading(let level, let text):
            #if os(macOS)
            let rendered = inlineMarkdownRendered(text, style: .heading(level))
            (rendered.text.font(headingFont(level)).fontWeight(.semibold) + tailText)
                .proseChipped(active: rendered.hasChips)
                .fixedSize(horizontal: false, vertical: true)
            #else
            (inlineMarkdown(text, codeBackground: false).font(headingFont(level)).bold() + tailText)
                .fixedSize(horizontal: false, vertical: true)
            #endif

        case .paragraph(let text):
            let rendered = inlineMarkdownRendered(text)
            (rendered.text + tailText)
                .proseChipped(active: rendered.hasChips)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: proseWidth, alignment: .leading)

        case .list(let items):
            #if os(macOS)
            let itemSpacing: CGFloat = 9
            #else
            let itemSpacing: CGFloat = 6
            #endif
            VStack(alignment: .leading, spacing: itemSpacing) {
                ForEach(items.indices, id: \.self) { i in
                    let rendered = inlineMarkdownRendered(items[i].text)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        #if os(macOS)
                        marker(items[i])
                        #else
                        marker(items[i]).foregroundStyle(.secondary)
                        #endif
                        (rendered.text + (i == items.count - 1 ? tailText : Text("")))
                            .proseChipped(active: rendered.hasChips)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: proseWidth, alignment: .leading)
                    }
                    .padding(.leading, CGFloat(items[i].indent) * 16)
                }
            }

        case .code(let language, let code):
            CodeBlockView(language: language, code: code)

        case .table(let table):
            MarkdownTableView(table: table, ink: ink)

        case .image(let source, let alt):
            MarkdownImageView(source: source, alt: alt)
                .frame(maxWidth: .infinity, alignment: .leading)

        case .quote(let text):
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.secondary.opacity(0.4)).frame(width: 3)
                #if os(iOS)
                SelectableText(text: text, role: base, ink: .secondary, markdown: true)
                    .frame(maxWidth: proseWidth, alignment: .leading)
                #else
                inlineMarkdown(text).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: proseWidth, alignment: .leading)
                #endif
            }
            #if os(macOS)
            // The bar is a greedy shape: without this the quote takes every point of height it is
            // offered and centres its text in a tall empty box. Hug the text, like web's border-left.
            .fixedSize(horizontal: false, vertical: true)
            #endif

        case .rule:
            Divider()
        }
    }

    /// A list item's marker: a task item's checkbox, else its bullet or number. `Text(Image:)` rather
    /// than a bare `Image` so the symbol sits on the text baseline and scales with the inherited font.
    private func marker(_ item: MarkdownListItem) -> Text {
        let text = listMarker(item).map { Text($0).monospacedDigit() } ?? Text("")
        guard let symbol = listMarkerSymbol(item) else { return text }
        let box = Text(Image(systemName: symbol))
        return item.ordered ? text + Text(" ") + box : box
    }

    private func headingFont(_ level: Int) -> Font {
        // The per-platform ramp lives in Typography.swift: each step sits at or above orbitProse so
        // an h4 never renders smaller than the prose it heads. Roughly mirrors web's heading em ramp.
        Font.orbitHeading(level)
    }
}

/// A GFM table rendered as a rounded, bordered grid — the desktop analogue of the web `.md table`.
/// The header row is semibold over a gray fill; cells carry inline Markdown, honour per-column
/// alignment, and size each column to its content so the grid hugs its width instead of filling the
/// pane. A table wider than the pane scrolls horizontally within its own bounds (web's `overflow-x`)
/// rather than overflowing the row — on a narrow iPhone an unbounded wide table clipped the table
/// *and* its sibling paragraphs by forcing the whole transcript row past the screen edge.
private struct MarkdownTableView: View {
    let table: MarkdownTable
    let ink: ProseInk
    #if os(iOS)
    private let border = Color.secondary.opacity(0.3)
    private let headerFill = Color.primary.opacity(0.06)
    #else
    // Web's `.md table`: --border lines, a --fill-muted header.
    private let border = OrbitTokens.Palette.border
    private let headerFill = OrbitTokens.Palette.fillMuted
    #endif
    private let cornerRadius: CGFloat = 6
    @Environment(\.citations) private var citations

    var body: some View {
        // `.fixedSize(horizontal:)` sizes the grid to its content, so a table wider than the pane
        // would push the whole transcript row past the screen edge and clip it (and its siblings)
        // on a narrow iPhone. Wrap it in a horizontal ScrollView — the wide grid scrolls within its
        // own bounds instead, mirroring web's `.md table` overflow-x and the CodeBlockView above. A
        // table narrower than the pane still hugs the left via the outer `maxWidth: .infinity`.
        HorizontalScrollView(showsIndicators: false) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(table.headers.indices, id: \.self) { c in
                        cell(table.headers[c], column: c, header: true, isLastRow: table.rows.isEmpty)
                    }
                }
                ForEach(table.rows.indices, id: \.self) { r in
                    GridRow {
                        let row = table.rows[r]
                        let isLastRow = r == table.rows.count - 1
                        ForEach(table.headers.indices, id: \.self) { c in
                            cell(c < row.count ? row[c] : "", column: c, header: false, isLastRow: isLastRow)
                        }
                    }
                }
            }
            .fixedSize(horizontal: true, vertical: true)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            .overlay(RoundedRectangle(cornerRadius: cornerRadius).strokeBorder(border, lineWidth: 1))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func cell(_ text: String, column: Int, header: Bool, isLastRow: Bool) -> some View {
        // A cell may hold an image (a reply listing its screenshots in a table); the inline parser
        // drops those, so the cell is split into its text and image pieces.
        let blocks = tableCellBlocks(text)
        let isLastColumn = column == table.headers.count - 1
        return VStack(alignment: frameAlignment(column).horizontal, spacing: 4) {
            ForEach(blocks.indices, id: \.self) { i in
                switch blocks[i] {
                case .image(let source, let alt):
                    MarkdownImageView(source: source, alt: alt, cap: MarkdownImageView.cellCap)
                case .paragraph(let text) where !citations.isEmpty && text.contains("](cite:"):
                    // The header's weight comes from the Markdown here: a text view takes none from around it.
                    SelectableText(segments: [ProseSegment(text: header && !text.contains("*") ? "**\(text)**" : text,
                                                           role: .tableCell, markdown: true)],
                                   ink: ink, fillWidth: false)
                case .paragraph(let text) where !header && (tableCellLinksFile(text) || tableCellLinksReference(text)):
                    SelectableText(segments: [ProseSegment(text: text, role: .tableCell, markdown: true)],
                                   ink: ink, fillWidth: false)
                case .paragraph(let text):
                    let rendered = inlineMarkdownRendered(text, style: .tableCell)
                    rendered.text.proseChipped(active: rendered.hasChips)
                default:
                    EmptyView()
                }
            }
        }
        .font(.orbitTableCell)
        // Only the header sets a weight: a body cell's `**bold**` runs keep their own.
        .fontWeight(header ? .semibold : nil)
        .frame(maxWidth: .infinity, alignment: frameAlignment(column))
        .lineSpacing(ProseLayout.tableLineSpacing)
        #if os(iOS)
        .padding(.vertical, 6)
        .padding(.horizontal, 8)
        #else
        // Web's `.md th, .md td` (6px 10px padding around 13px text at line-height 1.5 = ~32pt row):
        // split top/bottom padding slightly toward the bottom to offset SF Pro / PingFang SC's top
        // internal leading, and add 1pt horizontally so text clears the 1pt inner/outer border cleanly.
        .padding(.top, 6.5)
        .padding(.bottom, 9.5)
        .padding(.horizontal, 11)
        #endif
        // Fill the row's height so borders span full row height (never stopping under short text beside
        // an image), with a short cell level with the first line of a wrapped one beside it (web `vertical-align: top`).
        .frame(maxHeight: .infinity, alignment: .top)
        .background(header ? headerFill : Color.clear)
        // Draw only inner 1pt dividers (mirroring web's `border-right` / `border-bottom` with
        // `:last-child` removed) so the outer rounded border is never double-stroked.
        .overlay(alignment: .trailing) {
            if !isLastColumn {
                Rectangle().fill(border).frame(width: 1)
            }
        }
        .overlay(alignment: .bottom) {
            if !isLastRow {
                Rectangle().fill(border).frame(height: 1)
            }
        }
    }

    private func frameAlignment(_ column: Int) -> Alignment {
        switch column < table.alignments.count ? table.alignments[column] : .none {
        case .center:      return .center
        case .right:       return .trailing
        case .left, .none: return .leading
        }
    }
}

/// A fenced code block: monospaced, horizontally scrollable, with a copy button. The button is
/// hover-revealed on macOS and always visible on iOS, where there is no cursor to reveal it.
private struct CodeBlockView: View {
    let language: String?
    let code: String
    @State private var hovering = false
    @State private var copied = false

    var body: some View {
        HorizontalScrollView(showsIndicators: false) {
            // Both platforms use `SelectableText` (read-only TextKit 1 text view) unwrapped inside
            // `HorizontalScrollView` so wide code scrolls horizontally (web parity) while on macOS
            // participating seamlessly in cross-view drag selection across prose → code → prose.
            #if os(iOS)
            SelectableText(text: code, role: .code, ink: .primary)
                // Add scrollable tail room so the last characters of a long line can move fully out
                // from under the fixed trailing copy button.
                .padding(.leading, 10)
                .padding(.vertical, 10)
                .padding(.trailing, 54)
            #else
            // Web's `.md` line-height 1.6: 12.5pt mono lines 20pt apart, the half-leading above
            // the first line and below the last folded into the vertical padding.
            SelectableText(text: code, role: .code, ink: .primary, fillWidth: false)
                .padding(.vertical, 12.5)
                .padding(.horizontal, 12)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #if os(iOS)
        .background(.gray.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
        #else
        // Web's `.md pre`: a --bg-sunken fill inside a 1px --border-subtle edge.
        .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        #endif
        .overlay(alignment: .topTrailing) {
            if copyButtonShown {
                Button(action: copy) {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.orbitLabel)
                        #if os(iOS)
                        // Match web's small raised copy tile while keeping a HIG-sized invisible
                        // touch target around it. The opaque tile keeps code legible as it scrolls by.
                        .frame(width: 28, height: 28)
                        .background(Color.editorSurface, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(RoundedRectangle(cornerRadius: 6)
                            .stroke(Color.secondary.opacity(0.18), lineWidth: 1))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        #endif
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                #if os(iOS)
                .accessibilityLabel(copied ? "Copied" : "Copy code")
                #else
                .help("Copy code")
                .padding(6)
                #endif
            }
        }
        .onHover { hovering = $0 }
    }

    /// A hover-only action is unreachable on a touch screen. Keep desktop's quiet hover treatment,
    /// but expose the same one-tap whole-block copy action permanently on iPhone and iPad.
    private var copyButtonShown: Bool {
        #if os(iOS)
        true
        #else
        hovering
        #endif
    }

    private func copy() {
        PlatformPasteboard.copyString(code)
        PlatformHaptics.success()
        copied = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
    }
}

/// A Markdown image block. The runner (and hand-authored agent messages) reference an uploaded
/// attachment as `orbit-attachment:<id>`; those bytes are bearer-guarded, so an `<img src>` can't
/// reach them — they're fetched + decoded through the shared `AttachmentImageStore`, the same path a
/// user turn's images take, and shown as a rounded, aspect-fitted image (web's `.md-image`). A plain
/// http(s) source loads via `AsyncImage`. Anything else (a local path the client can't reach) falls
/// back to a paperclip chip, mirroring web's `md-image-unavailable`.
private struct MarkdownImageView: View {
    let source: String
    let alt: String
    // `ConsoleView` / `WikiChatViews` / `GuestSessionView` inject their own store (for guest
    // sessions that is the guest-route store, so it takes precedence). Outside a console — task
    // briefs/comments, project goals, Drive previews — fall back to the signed-in account's shared
    // store, and stay nil in previews/tests without either, never trapping on a missing environment.
    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    private var store: AttachmentImageStore? { envStore ?? app?.consoleRegistry?.attachments }
    @Namespace private var previewNS
    // A tap opens the shared full-screen viewer, like a sent-image thumbnail. Unused on macOS,
    // where the image isn't tappable.
    @State private var previewTarget: ImagePreviewTarget?
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.previewOwnerID) private var ownerID
    /// A file named by path is fetched on the tap (below); the chip says so while it is in flight.
    @State private var fetching = false
    /// The bytes of a path that named an image, once they have landed: drawn where the chip was. Held
    /// here rather than in the store, which is keyed by attachment id for what a turn carried.
    @State private var inlineImage: PlatformImage?
    /// Where a failed fetch is reported. The app model is what the transcript's own prose links
    /// report through, for the same reason: nothing else would.
    @Environment(AppModel.self) private var app: AppModel?
    /// The session's known picture sizes (see `TranscriptState.imageSizes`); empty outside a console.
    @Environment(\.attachmentImageSizes) private var imageSizes

    // web `.md-image { max-width: min(100%, 760px); max-height: 70vh }`, rendered at an exact fitted
    // size (below) against a fixed cap — the same approach as the sibling `ChatAttachmentImage` /
    // `ToolResultImageView` thumbnails. The iOS width cap stays comfortably under the narrowest phone
    // content pane (~328pt on a mini), so a wide image can never push the transcript row past the
    // screen edge; a tap opens the full-screen viewer for anything finer. (A pane-measuring version
    // rendered edge-to-edge, but a `fullScreenCover` transition could hand its `GeometryReader` a
    // stale / inset-free width that stuck, and the image overflowed again — a fixed cap is immune.)
    #if os(iOS)
    static let proseCap = CGSize(width: 300, height: 460)
    /// A table cell's image leaves room for the columns beside it on a phone; a tap still opens it full screen.
    static let cellCap = CGSize(width: 160, height: 160)
    #else
    static let proseCap = CGSize(width: 480, height: 360)
    static let cellCap = CGSize(width: 240, height: 240)
    #endif
    var cap: CGSize = proseCap

    /// Scale the source down to touch the cap (never up — web's `max-*` only shrinks), keeping aspect,
    /// so the rounded border hugs the image with no letterbox margin (see `ChatAttachmentImage`).
    /// A picture with a stored size is fitted from it loaded or not, so the placeholder is the frame it then takes.
    private func fitted(_ src: CGSize) -> CGSize {
        ImageFit.fitted(src, cap: cap, upscale: false)
    }

    var body: some View {
        if let id = attachmentID {
            attachmentImage(id)
        } else if let url = remoteURL {
            AsyncImage(url: url) { phase in
                switch phase {
                case .success(let image):
                    image.resizable().scaledToFit()
                        .frame(maxWidth: cap.width, maxHeight: cap.height, alignment: .leading)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) }
                case .failure:
                    unavailable
                default:
                    placeholder
                }
            }
        } else {
            // A path that names an image fetches itself on appearing (and again if the path under this
            // row changes); everything else waits for a tap.
            unavailable.task(id: inlineFetchPath) {
                if let path = inlineFetchPath { loadInline(path) }
            }
        }
    }

    @ViewBuilder private func attachmentImage(_ id: String) -> some View {
        if let store {
            Group {
                if let img = store.image(for: id) {
                    let size = fitted(imageSizes[id]?.cgSize ?? img.size)
                    withPreview(
                        Image(platformImage: img)
                            .resizable().scaledToFit()
                            .frame(width: size.width, height: size.height)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) },
                        image: img
                    )
                } else if let expired = store.expiry(id) {
                    ExpiredAttachmentFace(at: expired.expiredAt).frame(width: 120, height: 90)
                } else if store.isNotImage(id) {
                    unavailable   // the bytes didn't decode as an image
                } else if let known = imageSizes[id] {
                    // Waiting for the bytes in the picture's own box, so nothing moves when it lands.
                    let size = fitted(known.cgSize)
                    RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(width: size.width, height: size.height)
                } else {
                    placeholder
                }
            }
            .loadsAttachmentImage(id, from: store)
        } else {
            unavailable
        }
    }

    /// iOS: a tap expands the image into the shared full-screen viewer (pinch/pan/drag-to-dismiss) —
    /// the same preview, and the same zoom transition, a sent-image thumbnail or a tool-result image
    /// opens. In the console that's the session's viewer, opened on this image's page — named by the
    /// transcript item rendering this Markdown (`previewOwnerID`). Elsewhere its pager holds a single
    /// page: the renderer builds one `MarkdownImageView` per image and never tells any of them about
    /// the others. macOS: the image stays static (both helpers are no-ops there), matching the
    /// transcript's other thumbnails.
    @ViewBuilder private func withPreview(_ view: some View, image img: PlatformImage) -> some View {
        let id = ownerID.map { SessionPreviewImages.markdownKey(itemID: $0, source: source) } ?? source
        let item = PreviewImage.inline(id: id, image: img)
        view
            .imageTap({
                if let sessionPreview {
                    sessionPreview.open(id, [item], 0)
                } else {
                    previewTarget = ImagePreviewTarget(index: 0, id: id)
                }
            }, sourceID: id, ns: sessionPreview?.ns ?? previewNS)
            .imagePreview($previewTarget, images: [item], ns: previewNS)
    }

    private var placeholder: some View {
        RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(width: 200, height: 140)
    }

    /// The chip an image no client can render falls back to — and, for a file in the session's own
    /// directories, the way back to its bytes: the control plane asks the session's runner for them
    /// (see `fetch`).
    ///
    /// What the path is *named* decides how much is asked of the reader. An image (`.png`, `.jpg`,
    /// the mock an agent drew) is fetched unprompted and drawn in place — a reader who linked a
    /// picture meant to show one, and this is the difference between reading the reply and having to
    /// poke at it. Anything else stays a chip until tapped, which hands it to the platform instead.
    /// A path nobody can serve stays a label, which is what every one of these was before the
    /// artifact route could fetch the session's own files.
    @ViewBuilder
    private var unavailable: some View {
        if let path = fetchablePath {
            if let image = inlineImage {
                let size = fitted(image.size)
                withPreview(Image(platformImage: image)
                    .resizable().scaledToFit()
                    .frame(width: size.width, height: size.height)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) },
                    image: image)
            } else {
                Button { fetch(path) } label: { chip }
                    .buttonStyle(.plain)
                    .disabled(fetching)
                    .accessibilityHint("Open this file from the session's runner")
            }
        } else {
            chip
        }
    }

    private var chip: some View {
        HStack(spacing: 6) {
            if fetching {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: "paperclip").foregroundStyle(.secondary)
            }
            Text(alt.isEmpty ? "Image" : alt).lineLimit(1).truncationMode(.middle)
        }
        .font(.orbitLabel)
        .padding(.vertical, 4).padding(.horizontal, 8)
        .background(.gray.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
    }

    /// The path to ask the artifact route for, when this source is one of the session's own files
    /// (see `AttachmentLink.runnerArtifactPath`) and a console is around to ask through.
    private var fetchablePath: String? {
        guard store != nil, let sessionID = sessionPreview?.sessionID else { return nil }
        return AttachmentLink.runnerArtifactPath(source: source, sessionID: sessionID)
    }

    /// What comes back is decided by what it is, not by what the path promised: bytes that decode as
    /// an image are drawn in place (tappable into the same viewer every other image opens), anything
    /// else goes to the platform — the share sheet on iOS, `FileHandoff`'s list on a Mac, which
    /// has no such viewer. A fetch that comes back empty, or a tap on a path that turned out not to
    /// be an image, says so rather than leaving the reader unanswered.
    private func fetch(_ path: String) {
        guard !fetching, let store else { return }
        let preview = sessionPreview
        fetching = true
        Task {
            defer { fetching = false }
            guard let data = await store.artifactData(sessionID: preview?.sessionID ?? "", path: path) else {
                app?.showToast("Couldn't open that file", detail: path, tone: .error)
                return
            }
            if let image = PlatformImage(data: data) {
                inlineImage = image
                return
            }
            if !FileHandoff.deliver(data, named: AttachmentLink.fileName(inPath: path), app: app) {
                app?.showToast("Couldn't open that file", detail: path, tone: .error)
            }
        }
    }

    /// Fetch a path that names an image, unprompted, and draw it where the chip was. Nothing is
    /// handed to the platform here: bytes that do not decode as an image (a file wearing a .png name,
    /// a path whose file is gone) leave the chip in place, and the reader can still tap it.
    private func loadInline(_ path: String) {
        guard inlineImage == nil, !fetching, let store, let sessionID = sessionPreview?.sessionID else { return }
        fetching = true
        Task {
            defer { fetching = false }
            guard let data = await store.artifactData(sessionID: sessionID, path: path),
                  let image = PlatformImage(data: data) else { return }
            inlineImage = image
        }
    }

    /// The path to fetch unprompted: one that names an image (see `AttachmentLink.looksLikeImage`).
    /// Nil for everything else, which is also what keeps `loadInline` off a document.
    private var inlineFetchPath: String? {
        guard let path = fetchablePath, AttachmentLink.looksLikeImage(path: path) else { return nil }
        return path
    }

    /// The attachment id from an `orbit-attachment:<id>` source, `nil` for any other scheme — read the
    /// same way the session's viewer reads it when it gathers its pages.
    private var attachmentID: String? { AttachmentLink.attachmentID(source: source) }

    private var remoteURL: URL? {
        (source.hasPrefix("http://") || source.hasPrefix("https://")) ? URL(string: source) : nil
    }
}

/// A source or document link written in a paragraph. The web transcript turns the same link into
/// a `chat-file` chip; native keeps that affordance but adds a small in-app text preview so a reader
/// can inspect a `.tsx`, `.ts`, `.sql`, or Markdown file without leaving the conversation. Images
/// retain the link's label under a thumbnail and open the same viewer as other session images.
private struct MarkdownFileLinkView: View {
    let ref: MarkdownFileRef

    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.previewOwnerID) private var ownerID
    @Environment(\.openTextFilePreview) private var openTextFilePreview
    @Environment(\.l10n) private var l10n
    private var store: AttachmentImageStore? { envStore ?? app?.consoleRegistry?.attachments }
    @Namespace private var previewNS
    @State private var previewTarget: ImagePreviewTarget?
    @State private var localImage: PlatformImage?
    @State private var fetching = false
    /// The viewer outside a transcript (task detail, a review sheet, a guest view), where no host opens it.
    @State private var fallbackPreview: TextFilePreviewTarget?
    @State private var resolvedAttachment: ResolvedAttachment?
    #if os(macOS)
    @State private var macFallbackPreview: FilePreviewRequest?
    #endif
    /// The bundle this link opens, once the folder route has said so; nil while unread, for a single
    /// file, and wherever the route cannot be read — the chip below in every one of those, as on web.
    @State private var folder: AttachmentFolder?

    private struct ResolvedAttachment {
        let id: String
        let name: String
        let label: String
        let mime: String?
        let kind: FilePreviewKind?
    }

    private var attachmentID: String? { AttachmentLink.attachmentID(source: ref.href) }
    private var resolvedHit: ResolvedAttachment? {
        guard let id = attachmentID, let hit = resolvedAttachment, hit.id == id else { return nil }
        return hit
    }
    private var artifactPath: String? {
        guard let sessionID = sessionPreview?.sessionID else { return nil }
        if let url = URL(string: ref.href),
           let legacy = AttachmentLink.runnerArtifactPath(url, sessionID: sessionID) {
            return legacy
        }
        return AttachmentLink.checkoutRelativeFilePath(ref.href)
    }
    #if os(macOS)
    private var previewRequest: FilePreviewRequest? {
        guard !ref.isImage, expired == nil,
              let kind = FilePreviewLogic.previewKind(name: fileName, mime: resolvedHit?.mime) ?? resolvedHit?.kind else { return nil }
        if let id = attachmentID {
            return FilePreviewRequest(key: "attachment:\(id)", name: fileName, path: nil,
                                      mime: resolvedHit?.mime,
                                      source: .attachment(id: id), kind: kind)
        }
        if let path = artifactPath, let sessionID = sessionPreview?.sessionID {
            return FilePreviewRequest(key: "artifact:\(path)", name: fileName, path: path,
                                      source: .artifact(sessionID: sessionID, path: path), kind: kind)
        }
        return nil
    }

    private var isOpenInPanel: Bool {
        previewRequest.map { app?.isMacFilePreviewOpen(key: $0.key) == true } ?? false
    }
    #endif
    private var baseFileName: String { ref.fileName }
    private var fileName: String { resolvedHit?.name ?? baseFileName }
    private var label: String {
        if let hit = resolvedHit { return hit.label }
        return ref.label.isEmpty ? baseFileName : ref.label
    }
    private var image: PlatformImage? { localImage ?? attachmentID.flatMap { store?.image(for: $0) } }
    private var previewKey: String {
        ownerID.map { SessionPreviewImages.markdownKey(itemID: $0, source: ref.href) } ?? ref.href
    }
    private var previewImages: [PreviewImage] {
        image.map { [.inline(id: previewKey, image: $0)] } ?? []
    }
    private var canFetch: Bool { store != nil && (attachmentID != nil || artifactPath != nil) && expired == nil }
    /// What a read of this file was told, once its bytes have gone: the card says so and opens nothing.
    private var expired: ExpiredAttachment? { attachmentID.flatMap { store?.expiry($0) } }

    var body: some View {
        Group {
            if let folder {
                AttachmentFolderCard(folder: folder, linkText: ref.label)
            } else if let image {
                card
                    .imageTap({ openImage(image) }, sourceID: previewKey, ns: sessionPreview?.ns ?? previewNS)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(label)
                    .accessibilityHint("Preview image")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { openImage(image) }
            } else if canFetch {
                Button { fetch() } label: { card }
                    .buttonStyle(.plain)
                    .disabled(fetching)
                    .accessibilityLabel(fileName)
                    .accessibilityHint("Preview or open this file")
                    #if os(macOS)
                    .help(isOpenInPanel ? "Close \(fileName)" : (previewRequest != nil ? "Preview \(fileName)" : "Open \(fileName)"))
                    #endif
            } else if let expired {
                card
                    .accessibilityLabel(fileName)
                    .accessibilityHint(EvidenceFiles.expiredLine(expired.expiredAt, l10n: l10n))
            } else {
                card
                    .accessibilityLabel(fileName)
                    .accessibilityHint("This file is unavailable from the current session")
            }
        }
        .task(id: ref) { await loadThumbnail() }
        .task(id: ref) { await loadFolder() }
        .imagePreview($previewTarget, images: previewImages, ns: previewNS)
        .textFilePreview($fallbackPreview, app: app)
        #if os(macOS)
        .sheet(item: $macFallbackPreview) { target in
            FilePreviewDialogSheet(file: target)
        }
        #endif
    }

    private var card: some View {
        #if os(macOS)
        let activeOpen = isOpenInPanel && image == nil
        let cardFill = activeOpen ? OrbitTokens.Palette.brandTint : Color.editorSurface
        let cardStroke: Color = image != nil ? Color.primary.opacity(0.10)
            : expired != nil ? Color.secondary.opacity(0.6)
            : activeOpen ? OrbitTokens.Palette.brandBorder
            : canFetch ? Color.accentColor.opacity(0.22) : Color.primary.opacity(0.13)
        #else
        let cardFill = Color.editorSurface
        let cardStroke: Color = image != nil ? Color.primary.opacity(0.10)
            : expired != nil ? Color.secondary.opacity(0.6)
            : canFetch ? Color.accentColor.opacity(0.22) : Color.primary.opacity(0.13)
        #endif
        return VStack(spacing: 0) {
            if let image {
                Image(platformImage: image)
                    .resizable().scaledToFit()
                    .frame(height: 160)
                    .padding(12)
                    .frame(maxWidth: .infinity)
                    .background(Color.secondary.opacity(0.06))
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                            .frame(width: 26, height: 26)
                            .background(Color.editorSurface, in: RoundedRectangle(cornerRadius: 7))
                            .padding(8)
                    }
                Divider()
            }
            fileDetails
        }
        .frame(maxWidth: 320, alignment: .leading)
        .background(cardFill)
        .clipShape(RoundedRectangle(cornerRadius: image == nil ? 9 : 14))
        .overlay {
            RoundedRectangle(cornerRadius: image == nil ? 9 : 14)
                .strokeBorder(cardStroke,
                              style: StrokeStyle(lineWidth: 1, dash: expired != nil ? [3, 3] : []))
        }
        .contentShape(Rectangle())
    }

    private var fileDetails: some View {
        HStack(spacing: 8) {
            Group {
                if fetching {
                    ProgressView().controlSize(.small)
                } else if image != nil {
                    Image(systemName: "photo")
                        .frame(width: 30, height: 30)
                        .background(Color.accentColor.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
                } else {
                    Image(systemName: icon)
                }
            }
            .foregroundStyle(canFetch ? Color.accentColor : Color.secondary)
            VStack(alignment: .leading, spacing: 1) {
                Text(label)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    #if os(macOS)
                    .foregroundStyle(isOpenInPanel && image == nil ? OrbitTokens.Palette.brand : Color.primary)
                    #endif
                if let expired {
                    Text(EvidenceFiles.expiredLine(expired.expiredAt, l10n: l10n))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                } else if canFetch {
                    Text(image != nil ? imageCaption : "Preview file")
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            if canFetch && !fetching {
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .font(.orbitLabel)
        .padding(.vertical, image == nil ? 7 : 11)
        .padding(.horizontal, image == nil ? 10 : 12)
    }

    private var imageCaption: String {
        let kind = ref.isImage ? (fileName as NSString).pathExtension.uppercased() + " image" : "Image"
        #if os(macOS)
        return kind + " · Click to preview"
        #else
        return kind + " · Tap to preview"
        #endif
    }

    private func openImage(_ image: PlatformImage) {
        let item = PreviewImage.inline(id: previewKey, image: image)
        if let sessionPreview {
            sessionPreview.open(previewKey, [item], 0)
        } else {
            previewTarget = ImagePreviewTarget(index: 0, id: previewKey)
        }
    }

    /// Ask whether this link opens a folder bundle. Only a link whose name is not a picture asks —
    /// a picture's reader meant the picture, as on web (its `AttachmentLink`) — and only through the
    /// owner's store: a guest view keeps the chip without calling the route.
    private func loadFolder() async {
        folder = nil
        guard !ref.isImage, let id = attachmentID, let store else { return }
        folder = await store.folder(for: id)
    }

    private func loadThumbnail() async {
        localImage = nil
        guard ref.shouldLoadImage, let store else { return }
        if let id = attachmentID {
            fetching = true
            await store.load(id)
            fetching = false
            await store.keep(id)
        } else if let path = artifactPath, let sessionID = sessionPreview?.sessionID {
            fetching = true
            defer { fetching = false }
            if let data = await store.artifactData(sessionID: sessionID, path: path) {
                localImage = PlatformImage(data: data)
            }
        }
    }

    private var icon: String {
        switch AttachmentLink.fileName(inPath: fileName).split(separator: ".").last?.lowercased() {
        case "sql", "json", "md", "txt", "yaml", "yml": return "doc.text"
        case "ts", "tsx", "js", "jsx", "swift", "go", "py", "rs", "java", "kt": return "chevron.left.forwardslash.chevron.right"
        default: return "doc"
        }
    }

    private func fetch() {
        #if os(macOS)
        if let request = previewRequest {
            if app?.macFilePreviewPanelAvailable == true {
                app?.openMacFilePreview(request)
            } else {
                macFallbackPreview = request
            }
            return
        }
        #endif
        guard !fetching, let store else { return }
        fetching = true
        let id = attachmentID
        let path = artifactPath
        let sessionID = sessionPreview?.sessionID
        let requestedName = fileName
        let requestedMime = resolvedHit?.mime
        let currentBaseLabel = ref.label.isEmpty ? baseFileName : ref.label
        let shouldProbeMetadata = id != nil && resolvedHit == nil && !FilePreviewLogic.hasFileExtension(baseFileName)
        Task {
            defer { fetching = false }
            let file: ResolvedAttachmentFile?
            if let id {
                file = await store.resolveAttachmentFile(id, name: requestedName, mime: requestedMime, probe: shouldProbeMetadata)
            } else if let path, let sessionID {
                file = await store.artifactData(sessionID: sessionID, path: path)
                    .map { ResolvedAttachmentFile(data: $0, name: requestedName, mime: requestedMime, kind: nil) }
            } else {
                file = nil
            }
            guard let file else {
                // Told its bytes went, the card says so; anything else may come back.
                if expired == nil {
                    app?.showToast("Couldn't open that file", detail: requestedName, tone: .error)
                }
                return
            }
            if let id, shouldProbeMetadata {
                resolvedAttachment = ResolvedAttachment(
                    id: id,
                    name: file.name,
                    label: FilePreviewLogic.isGenericAttachmentName(currentBaseLabel) ? file.name : currentBaseLabel,
                    mime: file.mime,
                    kind: file.kind
                )
                #if os(macOS)
                if let kind = file.kind {
                    let request = FilePreviewRequest(
                        key: "attachment:\(id)",
                        name: file.name,
                        path: nil,
                        mime: file.mime,
                        source: .attachment(id: id),
                        kind: kind
                    )
                    if app?.macFilePreviewPanelAvailable == true {
                        app?.openMacFilePreview(request)
                    } else {
                        macFallbackPreview = request
                    }
                    return
                }
                #endif
            }
            // An old link may have lost its filename. Decode the bytes before choosing a reader:
            // a screenshot must open as an image even when its label only says "View screenshot".
            if let image = PlatformImage(data: file.data) {
                localImage = image
                if let id { store.seed(id, data: file.data) }
                openImage(image)
                return
            }
            if let preview = TextFilePreview(data: file.data, fileName: file.name, mime: file.mime) {
                let target = TextFilePreviewTarget(preview: preview, data: file.data, title: file.name)
                if let openTextFilePreview {
                    openTextFilePreview(target)
                } else {
                    fallbackPreview = target
                }
            } else if !FileHandoff.deliver(file.data, named: file.name, app: app) {
                app?.showToast("Couldn't open that file", detail: file.name, tone: .error)
            }
        }
    }
}

/// A link to a folder bundle (web's `.md-folder` card): its pictures in a grid of 4:3 thumbnails
/// cropped from the top, eight before "Show all N pictures", each opening the session's image
/// viewer; its other files — documents and pictures whose bytes have gone — as the ordinary file
/// chips under the grid. Android follows this layout.
struct AttachmentFolderCard: View {
    let folder: AttachmentFolder
    /// The link's own words, the card's first title candidate.
    let linkText: String

    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.previewOwnerID) private var ownerID
    private var store: AttachmentImageStore? { envStore ?? app?.consoleRegistry?.attachments }
    @Namespace private var previewNS
    @State private var all = false
    @State private var previewTarget: ImagePreviewTarget?

    private var shown: [AttachmentFolder.File] { folder.shownPictures(all: all) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "folder").foregroundStyle(.secondary)
                Text(folder.title(linkText: linkText))
                    .fontWeight(.medium)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(folder.countLine)
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            .font(.orbitLabel)
            if !shown.isEmpty {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 160), spacing: 8)], spacing: 8) {
                    ForEach(shown, id: \.id) { file in cell(file) }
                }
            }
            if let showAll = folder.showAllLine, !all {
                Button(showAll) { all = true }
                    .buttonStyle(.plain)
                    .font(.orbitMeta)
                    .foregroundStyle(Color.accentColor)
            }
            let others = folder.others
            if !others.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(others, id: \.id) { file in
                        // The ordinary chip, with its own preview and expiry handling; naming the
                        // path as the name keeps a document out of the image path and a dead
                        // picture in it, where its chip can say its bytes are gone.
                        MarkdownFileLinkView(ref: MarkdownFileRef(href: "orbit-attachment:\(file.id)",
                                                                  label: file.path, name: file.path))
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: 760, alignment: .leading)
        .background(Color.editorSurface)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Color.primary.opacity(0.13)) }
        .imagePreview($previewTarget, images: pages, ns: previewNS, store: store)
    }

    /// One grid cell: the picture cropped from the top at 4:3, its path under it.
    private func cell(_ file: AttachmentFolder.File) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Color.clear
                .aspectRatio(4 / 3, contentMode: .fit)
                .overlay {
                    GeometryReader { geo in
                        if let image = store?.image(for: file.id) {
                            Image(platformImage: image)
                                .resizable()
                                .scaledToFill()
                                .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
                                .clipped()
                        } else {
                            RoundedRectangle(cornerRadius: 6).fill(.quaternary)
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Color.primary.opacity(0.08)) }
                .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
                .imageTap({ open(file) }, sourceID: pageKey(file), ns: sessionPreview?.ns ?? previewNS)
                .loadsAttachmentImage(file.id, from: store)
            Text(file.path)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    /// Every picture as a pager page, so a tap pages the folder's grid, not just the one cell.
    private var pages: [PreviewImage] {
        folder.pictures.map { PreviewImage.attachment(id: pageKey($0), attachmentID: $0.id) }
    }

    private func open(_ file: AttachmentFolder.File) {
        guard let index = folder.pictures.firstIndex(where: { $0.id == file.id }) else { return }
        if let sessionPreview {
            sessionPreview.open(pageKey(file), pages, index)
        } else {
            previewTarget = ImagePreviewTarget(index: index, id: pageKey(file))
        }
    }

    private func pageKey(_ file: AttachmentFolder.File) -> String {
        let base = ownerID.map {
            SessionPreviewImages.markdownKey(itemID: $0, source: "orbit-attachment:\(folder.id)")
        } ?? "folder:\(folder.id)"
        return base + "#" + file.id
    }
}

enum InlineMarkdownStyle: Hashable {
    case prose
    case heading(Int)
    case bilingual
    case tableCell

    #if os(macOS)
    var codeFont: Font {
        switch self {
        case .prose, .tableCell: return .orbitInlineCode
        case .heading(let level): return .orbitHeadingInlineCode(level)
        case .bilingual: return .orbitBilingualInlineCode
        }
    }

    var boldCodeFont: Font {
        switch self {
        case .prose, .tableCell: return .orbitInlineCodeMedium
        case .heading(let level): return .orbitHeadingInlineCode(level)
        case .bilingual: return .orbitBilingualInlineCode
        }
    }

    var strongFont: Font? {
        switch self {
        case .prose: return .orbitProseStrong
        case .bilingual: return .orbitBilingualStrong
        case .tableCell: return .orbitTableCellStrong
        case .heading: return nil
        }
    }
    #endif
}

private struct InlineMarkdownCacheKey: Hashable {
    let source: String
    let codeBackground: Bool
    let style: InlineMarkdownStyle
}

@MainActor private var inlineMarkdownCache: [InlineMarkdownCacheKey: (text: Text, hasChips: Bool)] = [:]
@MainActor private var inlineMarkdownPreviousCache: [InlineMarkdownCacheKey: (text: Text, hasChips: Bool)] = [:]

/// Cached inline-Markdown render for `MarkdownBlockView` and bilingual originals: avoids re-parsing
/// CommonMark, re-running `LinkDetection` and re-building `ProseChips` on repeated SwiftUI passes,
/// and tells `proseChipped` whether any chip actually exists so plain paragraphs skip the duplicate
/// `TextRenderer` layout.
@MainActor func inlineMarkdownRendered(
    _ s: String,
    codeBackground: Bool = true,
    style: InlineMarkdownStyle = .prose
) -> (text: Text, hasChips: Bool) {
    let key = InlineMarkdownCacheKey(source: s, codeBackground: codeBackground, style: style)
    if let hit = inlineMarkdownCache[key] { return hit }
    if let hit = inlineMarkdownPreviousCache[key] {
        if inlineMarkdownCache.count >= 1024 {
            inlineMarkdownPreviousCache = inlineMarkdownCache
            inlineMarkdownCache.removeAll(keepingCapacity: true)
        }
        inlineMarkdownCache[key] = hit
        return hit
    }
    if inlineMarkdownCache.count >= 1024 {
        inlineMarkdownPreviousCache = inlineMarkdownCache
        inlineMarkdownCache.removeAll(keepingCapacity: true)
    }
    guard var attributed = try? AttributedString(
        markdown: s,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    ) else {
        let result = (Text(s), false)
        inlineMarkdownCache[key] = result
        return result
    }
    // SwiftUI renders the `.code` inline intent as monospace but draws no fill, so inline code
    // blends into prose. Mirror the web `.md code` chip by tinting those runs. Ranges are captured
    // before mutating: attribute-only edits leave the text — and thus these indices — stable, and a
    // single Text keeps wrapping/selection intact. SwiftUI can't round or pad a per-run background,
    // so this is a flat tint — kept faint so a code-dense paragraph doesn't read as speckled, rather
    // than web's rounded, bordered pill. Headings pass codeBackground: false on iOS: a tint bar
    // behind a filename in a large bold heading reads as clutter.
    #if os(iOS)
    if codeBackground {
        let codeRanges = attributed.runs
            .filter { $0.inlinePresentationIntent?.contains(.code) == true }
            .map(\.range)
        for range in codeRanges {
            attributed[range].backgroundColor = Color.secondary.opacity(0.08)
        }
    }
    #endif
    // Capture inline file-reference runs before dead-link stripping so macOS can draw them as
    // compact paperclip chips (`ProseChips`) rather than plain text or block-splitting cards.
    #if os(macOS)
    var fileRanges: [Range<AttributedString.Index>] = []
    var fileURLs: [URL] = []
    var lastFileURL: URL?
    for run in attributed.runs {
        if let url = run.link, AttachmentLink.isFileReference(url) {
            if let last = fileRanges.last, lastFileURL == url, last.upperBound == run.range.lowerBound {
                fileRanges[fileRanges.count - 1] = last.lowerBound..<run.range.upperBound
            } else {
                fileRanges.append(run.range)
                fileURLs.append(url)
                lastFileURL = url
            }
        } else {
            lastFileURL = nil
        }
    }
    var htmlChipLinks: [(range: Range<AttributedString.Index>, url: URL)] = []
    for (range, url) in zip(fileRanges, fileURLs) {
        let label = String(attributed[range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
        if AttachmentLink.looksLikeHTML(path: label) || AttachmentLink.looksLikeHTML(path: url.absoluteString),
           let previewURL = AttachmentLink.htmlPreviewLinkURL(href: url.absoluteString,
                                                              name: label.isEmpty ? AttachmentLink.fileName(inPath: url.absoluteString) : label) {
            htmlChipLinks.append((range: range, url: previewURL))
        }
    }
    #endif
    // A file reference in a block that cannot host a SwiftUI file card (a heading, a table's header) is
    // still drawn as muted prose instead of a tinted link whose click could only do nothing. The
    // iOS selectable renderer adds the matching paperclip glyph. The same goes for a reference this
    // app has no screen for (`ReferenceLink.isInert`) and a link that may not leave the app
    // (`ExternalLink.isDead`). Ranges first, as above.
    let deadRanges = attributed.runs
        .filter { run in
            run.link.map { AttachmentLink.isFileReference($0) || ReferenceLink.isInert($0) || ExternalLink.isDead($0) } == true
        }
        .map(\.range)
    for range in deadRanges {
        attributed[range].link = nil
    }
    #if os(macOS)
    // Style inline file references as pill-free paperclip + text: muted secondary when inert,
    // brand link colour when clickable (e.g. HTML preview links in table cells / bilingual originals).
    for range in fileRanges {
        attributed[range].swiftUI.foregroundColor = (style == .bilingual ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text2)
    }
    for item in htmlChipLinks {
        attributed[item.range].link = item.url
        attributed[item.range].swiftUI.foregroundColor = (style == .bilingual ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.brand)
    }
    // Soften CommonMark `**bold**` (default 700 bold) to semibold in primary prose and medium in
    // bilingual English originals so emphasis stays calm and readable like web's hierarchy.
    if let strongFont = style.strongFont {
        let strongRuns: [(range: Range<AttributedString.Index>, italic: Bool)] = attributed.runs.compactMap { run in
            guard let intent = run.inlinePresentationIntent,
                  intent.contains(.stronglyEmphasized),
                  !intent.contains(.code),
                  !fileRanges.contains(where: { $0.overlaps(run.range) }) else { return nil }
            return (run.range, intent.contains(.emphasized))
        }
        for item in strongRuns {
            attributed[item.range].inlinePresentationIntent?.remove(.stronglyEmphasized)
            attributed[item.range].swiftUI.font = item.italic ? strongFont.italic() : strongFont
        }
    }
    // The Mac draws inline code and Orbit object chips, and pill-free inline file references (`ProseChips`).
    let result = ProseChips.render(
        LinkDetection.linkifying(attributed),
        codeChips: codeBackground,
        codeFont: style.codeFont,
        boldCodeFont: style.boldCodeFont,
        fileRanges: fileRanges,
        muted: style == .bilingual
    )
    #else
    let result = (Text(LinkDetection.linkifying(attributed)), false)
    #endif
    inlineMarkdownCache[key] = result
    return result
}

/// Inline-only Markdown (bold/italic/code/links/strikethrough), newlines preserved. Used for the
/// text inside a single block; block structure is handled by `MarkdownBlockView`.
@MainActor func inlineMarkdown(_ s: String, codeBackground: Bool = true) -> Text {
    inlineMarkdownRendered(s, codeBackground: codeBackground).text
}

/// Thread-safe two-generation cache for parsed + linkified inline `AttributedString` values shared
/// by both macOS and iOS `SelectableText` builders (`AttributedString` is a pure value type).
private final class InlineMarkdownAttributedCache: @unchecked Sendable {
    static let shared = InlineMarkdownAttributedCache()
    private static let cap = 512

    private let lock = NSLock()
    private var current: [String: AttributedString] = [:]
    private var previous: [String: AttributedString] = [:]

    func get(_ source: String) -> AttributedString? {
        lock.lock()
        defer { lock.unlock() }
        if let hit = current[source] { return hit }
        if let hit = previous[source] {
            if current.count >= Self.cap {
                previous = current
                current.removeAll(keepingCapacity: true)
            }
            current[source] = hit
            return hit
        }
        return nil
    }

    func set(_ value: AttributedString, for source: String) {
        lock.lock()
        defer { lock.unlock() }
        if current.count >= Self.cap {
            previous = current
            current.removeAll(keepingCapacity: true)
        }
        current[source] = value
    }
}

/// The same inline-Markdown parse as `inlineMarkdown`, but returning the raw `AttributedString` so
/// `SelectableText` (macOS and iOS) can restyle it into a read-only text view. Cached in a bounded
/// two-generation store so scrolling, hover tail toggles, and session revisits skip CommonMark
/// re-parsing and `LinkDetection`. Falls back to the plain string on a parse failure.
func inlineMarkdownAttributed(_ s: String) -> AttributedString {
    if let cached = InlineMarkdownAttributedCache.shared.get(s) { return cached }
    let parsed = (try? AttributedString(
        markdown: s,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    )) ?? AttributedString(s)
    let linked = LinkDetection.linkifying(parsed)
    InlineMarkdownAttributedCache.shared.set(linked, for: s)
    return linked
}

/// Words a `MarkdownView` draws at the end of its last line: a translated reply's
/// "Translated · Show original" (docs/mocks/translation-reply-hover) or "Translated · Hide original"
/// (docs/mocks/translation-bilingual-hover). Always in the line, so showing it never re-wraps the
/// text; clear until `shown`, when `action` becomes a link to `url`, which the view holding it
/// answers through `openURL` (on iOS, `SelectableText` draws it and hands its link there too).
struct MarkdownTail: Hashable {
    /// The scheme of the in-app links a tail opens (`orbit-translation:flip`, `:hide-original`).
    static let scheme = "orbit-translation"

    var lead: String
    var action: String
    var url: URL
    var shown: Bool
    /// A second press after " · ": with both languages on, "Hide translation" beside "Hide original"
    /// (docs/mocks/translation-original-only).
    var extra: Extra? = nil

    struct Extra: Hashable {
        var action: String
        var url: URL
    }

    var text: Text {
        var lead = AttributedString("  \(self.lead) · ")
        var action = AttributedString(self.action)
        action.swiftUI.underlineStyle = .single
        var sep = AttributedString(extra == nil ? "" : " · ")
        var second = AttributedString(extra?.action ?? "")
        second.swiftUI.underlineStyle = .single
        if shown {
            lead.swiftUI.foregroundColor = .secondary
            sep.swiftUI.foregroundColor = .secondary
            action.link = url
            second.link = extra?.url
        } else {
            lead.swiftUI.foregroundColor = .clear
            sep.swiftUI.foregroundColor = .clear
            action.swiftUI.foregroundColor = .clear
            second.swiftUI.foregroundColor = .clear
        }
        return Text(lead + action + sep + second).font(.orbitMeta)
    }
}

extension Text {
    /// macOS 15: the prose chips (`ProseChips`) — inline code's and an Orbit link's — drawn under these words by an
    /// unselectable copy of them laid out at the same size (`ProseChipUnderlay`): the selectable text the transcript
    /// draws takes no custom renderer. The words themselves stay selectable. As it was elsewhere.
    @ViewBuilder func proseChipped(active: Bool = true) -> some View {
        #if os(macOS)
        if active, #available(macOS 15, *) {
            self.background(alignment: .topLeading) {
                self.textRenderer(ProseChipUnderlay())
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.disabled)
                    .accessibilityHidden(true)
                    .allowsHitTesting(false)
            }
        } else {
            self
        }
        #else
        self
        #endif
    }
}

extension View {
    /// iOS draws a `Text`'s links in the tint whatever colour their runs carry, so a shown tail's action
    /// would turn blue: the text holding it takes the tail's grey instead (docs/mocks/translation-bilingual-hover).
    /// Any other link in that same text is grey too while the tail shows. macOS keeps the runs' own colour.
    func tailTint(_ tail: MarkdownTail?) -> some View {
        #if os(iOS)
        tint(tail?.shown == true ? Color.secondary : nil)
        #else
        self
        #endif
    }
}

extension Color {
    /// Long-form transcript ink, matching web's `--text-1` (#1f2329 light / #c9ced5 dark). A hair
    /// softer and cooler than the system label — over a long reply, full-strength label reads
    /// harsher, and on dark the system white is brighter than web's muted grey.
    static let transcriptInk = Color(
        light: Color(red: 0x1F / 255, green: 0x23 / 255, blue: 0x29 / 255),
        dark:  Color(red: 0xC9 / 255, green: 0xCE / 255, blue: 0xD5 / 255)
    )

    /// Secondary ink for bilingual originals, matching web/macOS `--text-3` (#8F959E light / #9A9FA8 dark)
    /// so English reference lines stay calm beneath primary prose.
    static let bilingualOriginalInk = Color(
        light: Color(red: 0x8F / 255, green: 0x95 / 255, blue: 0x9E / 255),
        dark:  Color(red: 0x9A / 255, green: 0x9F / 255, blue: 0xA8 / 255)
    )
}

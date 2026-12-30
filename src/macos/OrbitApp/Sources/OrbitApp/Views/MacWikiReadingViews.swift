#if os(macOS)
import AppKit
import SwiftUI
import OrbitKit

// Desktop Wiki reading pages for macOS, matching the web's `@media (min-width: 961px)` layout:
// - Document & Article pages centered at max-width 760pt (`.wk-art-page`)
// - Browse, A–Z index & Plan pages centered at max-width 880pt (`.wk-page--reading > .wk-layout > .wk-main > *`)
// - Clickable breadcrumbs at the top (`Wiki › ...`), no phone `list.bullet` toolbar button
// - Clean `ScrollView` instead of raw macOS `List` chrome

// MARK: - Document page

struct MacWikiDocPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    let doc: WikiDoc
    let github: String?
    let written: (written: Int, total: Int)?
    var summaries: [String: String] = [:]
    var section: String?
    var actions = WikiDocActions()
    var seen: Double = 0
    var added: [String: Set<String>] = [:]
    var quoted: Set<String> = []
    var would: Set<String> = []

    @State private var openNote: WikiDocOpenNote?
    @State private var openMark: WikiDocOpenMark?
    @State private var allFootnotes = false
    @State private var expanded: Set<String> = []
    @State private var nextMark = 0
    /// Where the section headings on screen stand, kept out of `@State` so scrolling a document
    /// never triggers a full-page SwiftUI re-render (mirrors `WikiDocView.WikiDocHeadingTops`).
    @State private var headingTops = MacWikiHeadingTops()

    private var notes: [Int: WikiDocFootnote] {
        Dictionary((doc.footnotes ?? []).map { ($0.n, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private var markedRows: [String] {
        var seen: Set<String> = []
        var out: [String] = []
        for sec in doc.sections ?? [] {
            for group in sectionGroups(for: sec) {
                let hasMark: Bool
                switch group {
                case .prose(let items):
                    hasMark = items.contains { ($0.block.sentences ?? []).contains { WikiDocLogic.mark($0) != nil } }
                case .island(_, let block):
                    hasMark = (block.sentences ?? []).contains { WikiDocLogic.mark($0) != nil }
                }
                let id = "\(sec.key).\(group.anchorIndex)"
                if hasMark, seen.insert(id).inserted { out.append(id) }
            }
        }
        return out
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    MacWikiCrumb(items: crumbItems)
                    Text(doc.title)
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 10)
                        .accessibilityAddTraits(.isHeader)
                    WikiTagFlow(tags: [WikiTag(text: doc.category?.title ?? doc.category?.key ?? "", category: true)]
                        + WikiDocLogic.tags(doc, l10n: l10n).map { WikiTag(text: $0, category: false) })
                        .padding(.top, 12)
                    updatedLine
                        .padding(.top, 10)
                    if doc.status == .needsReview {
                        reviewBanner(proxy: proxy)
                            .padding(.top, 14)
                    }
                    scopeCard
                        .padding(.top, 14)
                    sectionsBody
                        .padding(.top, 8)
                    footnotesSection
                    entriesSection
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.pageSide)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .background(OrbitTokens.Palette.bgBase)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { headingTops.page = $0 }
            .onAppear { if let shown = headingTops.sectionShown { actions.sectionInView(shown) } }
            .task(id: section) {
                guard let section else { return }
                try? await Task.sleep(nanoseconds: 250_000_000)
                withAnimation { proxy.scrollTo("sec-\(section)", anchor: .top) }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if let n = Self.note(from: url) {
                openNote = WikiDocOpenNote(n: n)
                return .handled
            }
            if let mark = Self.mark(from: url) {
                openMark = mark
                return .handled
            }
            return .leaving(url)
        })
        .sheet(item: $openNote) { opened in
            if let footnote = notes[opened.n] {
                WikiDocFootnoteSheet(footnote: footnote,
                                     entry: footnote.viaEntryId.flatMap { id in doc.entries?.first { $0.id == id } },
                                     github: github) { target in
                    openNote = nil
                    actions.openSource(target)
                } openEntry: { id in
                    openNote = nil
                    actions.openEntry(id)
                }
                .frame(minWidth: 460, minHeight: 340)
            }
        }
        .sheet(item: $openMark) { mark in
            if let note = markNote(mark) {
                WikiDocMarkBubble(note: note) { n in
                    openMark = nil
                    openNote = WikiDocOpenNote(n: n)
                } openEntry: { id in
                    openMark = nil
                    actions.openEntry(id)
                }
                .frame(minWidth: 400, minHeight: 200)
            }
        }
    }

    private var crumbItems: [MacWikiCrumb.Item] {
        var items = [MacWikiCrumb.Item(WikiCopy.title(l10n)) { model.nav.popToRoot() }]
        if let cat = doc.category?.title, !cat.isEmpty {
            items.append(MacWikiCrumb.Item(cat) { actions.openBrowse() })
        }
        return items
    }

    private func headingMoved(_ key: String, top: CGFloat?) {
        headingTops.tops[key] = top
        let line = headingTops.page.map { $0.minY + $0.height * 0.25 } ?? 260
        let above = headingTops.tops.filter { $0.value <= line }.max { $0.value < $1.value }?.key
        let first = (doc.sections ?? []).first?.key
        let below = headingTops.tops.min { $0.value < $1.value }?.key
        guard let current = above ?? (headingTops.sectionShown == nil || below == first ? below : headingTops.sectionShown),
              current != headingTops.sectionShown else { return }
        headingTops.sectionShown = current
        actions.sectionInView(current)
    }

    @ViewBuilder
    private var updatedLine: some View {
        if doc.written {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(WikiDocLogic.updatedParts(doc, l10n: l10n).joined(separator: " · "))
                    .foregroundStyle(OrbitTokens.Palette.text3)
                if let warn = WikiDocLogic.updatedWarn(doc, l10n: l10n) {
                    Text("· \(warn)").foregroundStyle(OrbitTokens.Palette.warningSolid)
                }
            }
            .font(.orbitNote)
            .fixedSize(horizontal: false, vertical: true)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "clock")
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                (Text(WikiDocCopy.notWritten(l10n)).bold() + Text(" ")
                    + Text(WikiDocLogic.notWrittenNote(written: written?.written, total: written?.total, l10n: l10n)))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        }
    }

    private func reviewBanner(proxy: ScrollViewProxy) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.orbitGlyph)
                .foregroundStyle(OrbitTokens.Palette.warningSolid)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 8) {
                (Text(WikiDocCopy.needsReview(l10n)).bold().foregroundColor(OrbitTokens.Palette.warningSolid)
                    + Text(" · ") + Text(WikiDocLogic.needsReviewText(doc, l10n: l10n)))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 12) {
                    WikiFlowLayout(spacing: 8) {
                        ForEach(WikiDocLogic.legend(doc, l10n: l10n), id: \.mark) { item in
                            HStack(spacing: 4) {
                                WikiDocMarkLabel(mark: item.mark)
                                Text(WikiArticleCopy.count(item.count, l10n: l10n))
                                    .font(.orbitNote)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }
                    }
                    Spacer(minLength: 8)
                    Button(WikiDocCopy.nextMarked(l10n)) {
                        let rows = markedRows
                        guard !rows.isEmpty else { return }
                        let row = rows[nextMark % rows.count]
                        nextMark += 1
                        withAnimation { proxy.scrollTo(row, anchor: .center) }
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.warningSolid.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.warningSolid.opacity(0.3), lineWidth: 1))
    }

    /// Desktop `.wk-dc-scope`: 2-column key-value card (`104pt` label + flexible value), expanded like web desktop.
    private var scopeCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            scopeRow(WikiDocCopy.question(l10n)) {
                Text(doc.question ?? "")
                    .font(.orbitListSubtitle.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let audience = doc.audience, !audience.isEmpty {
                scopeRow(WikiDocCopy.writtenFor(l10n)) { scopeBullets(audience) }
            }
            if let covers = doc.scopeIn, !covers.isEmpty {
                scopeRow(WikiDocCopy.covers(l10n)) { scopeBullets(covers) }
            }
            if let out = doc.scopeOut, !out.isEmpty {
                scopeRow(WikiDocCopy.notCovered(l10n)) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(out.enumerated()), id: \.offset) { _, line in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text("•").foregroundStyle(OrbitTokens.Palette.text2)
                                Text(line.text)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                    .fixedSize(horizontal: false, vertical: true)
                                ForEach(line.docs ?? [], id: \.slug) { target in
                                    Button(WikiDocLogic.scopeTarget(target)) { actions.openDoc(target.slug) }
                                        .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                                }
                            }
                            .font(.orbitListSubtitle)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
    }

    private func scopeRow<V: View>(_ label: String, @ViewBuilder value: () -> V) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 104, alignment: .leading)
                .padding(.top, 1)
            value()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func scopeBullets(_ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("•").foregroundStyle(OrbitTokens.Palette.text2)
                    Text(line)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.orbitListSubtitle)
            }
        }
    }

    private var sectionsBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(doc.sections ?? [], id: \.key) { sec in
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(sec.number ?? 0)")
                            .font(.orbitWikiSectionHeading.monospacedDigit())
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        Text(WikiArticleLogic.plainWords(sec.title))
                            .font(.orbitWikiSectionHeading)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        if WikiChatLogic.sectionUpdated(sec.change, seen: seen) {
                            Button {
                                actions.seeChanges?(sec)
                            } label: {
                                Text(WikiChatCopy.sectionUpdated(l10n))
                                    .font(.orbitBadge.weight(.semibold))
                                    .foregroundStyle(OrbitTokens.Palette.brand)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(OrbitTokens.Palette.brandTint, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                        if sec.stale == true {
                            Label(WikiDocCopy.rewritePending(l10n), systemImage: "arrow.triangle.2.circlepath")
                                .font(.orbitBadge.weight(.medium))
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.top, 30)
                    .padding(.bottom, 8)
                    .overlay(alignment: .bottom) {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle)
                    }
                    .id("sec-\(sec.key)")
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { top in
                        headingMoved(sec.key, top: top)
                    }
                    .onDisappear { headingMoved(sec.key, top: nil) }
                    .accessibilityAddTraits(.isHeader)

                    if would.contains(WikiChatLogic.sectionID(doc: doc.slug, key: sec.key)) {
                        Label(WikiChatCopy.cardWouldRewrite(l10n), systemImage: "pencil.line")
                            .font(.orbitBadge.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.brand)
                            .padding(.top, 4)
                    }

                    if sec.written == false {
                        Text(WikiDocCopy.sectionNotWritten(l10n))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .padding(.top, 6)
                    } else {
                        let groups = sectionGroups(for: sec)
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                                groupView(group, section: sec)
                                    .id("\(sec.key).\(group.anchorIndex)")
                            }
                        }
                        .padding(.top, 8)
                    }
                }
            }
        }
    }

    private enum WikiDocBlockGroup {
        case prose([(index: Int, block: WikiDocBlock)])
        case island(index: Int, block: WikiDocBlock)

        var anchorIndex: Int {
            switch self {
            case .prose(let items): return items.first?.index ?? 0
            case .island(let index, _): return index
            }
        }
    }

    private func sectionGroups(for section: WikiDocSection) -> [WikiDocBlockGroup] {
        var groups: [WikiDocBlockGroup] = []
        var pending: [(index: Int, block: WikiDocBlock)] = []
        func flush() {
            if !pending.isEmpty {
                groups.append(.prose(pending))
                pending = []
            }
        }
        for (index, block) in (section.blocks ?? []).enumerated() {
            switch block.kind {
            case .code, .diagram:
                flush()
                groups.append(.island(index: index, block: block))
            default:
                pending.append((index, block))
            }
        }
        flush()
        return groups
    }

    @ViewBuilder
    private func groupView(_ group: WikiDocBlockGroup, section: WikiDocSection) -> some View {
        switch group {
        case .prose(let items):
            let built = Self.buildDocProse(
                items: items,
                section: section,
                docSlug: doc.slug,
                docNumber: doc.number,
                notes: notes,
                openNote: openNote?.n,
                quoted: quoted,
                added: added[section.key] ?? [],
                l10n: l10n
            )
            let renderKey = docProseKey(items: items, sectionKey: section.key)
            let ask = actions.ask
            let startsHeading = items.first?.block.kind == .heading
            MacAttributedSelectableText(
                attributedText: built.attributed,
                renderKey: renderKey,
                fillWidth: true,
                contextMenuItemProvider: ask.map { askAction in
                    { charIndex in
                        guard let request = Self.askRequest(at: charIndex, in: built.askRanges) else { return nil }
                        return MacWikiContextMenuTarget.makeItem(
                            title: WikiChatCopy.ask(l10n),
                            systemImage: "ellipsis.bubble"
                        ) { askAction(request) }
                    }
                }
            )
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, startsHeading ? 8 : 0)
        case .island(_, let block):
            islandView(block)
        }
    }

    @ViewBuilder
    private func islandView(_ block: WikiDocBlock) -> some View {
        switch block.kind {
        case .code:
            let codeText = block.text ?? ""
            HorizontalScrollView(showsIndicators: false) {
                MacAttributedSelectableText(
                    attributedText: Self.buildCodeText(codeText),
                    renderKey: docCodeKey(codeText),
                    fillWidth: false,
                    wraps: false
                )
                .padding(14)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        case .diagram:
            WikiDiagram(source: block.text ?? "")
        default:
            EmptyView()
        }
    }

    private func docCodeKey(_ text: String) -> Int {
        var hasher = Hasher()
        hasher.combine("wiki-code")
        hasher.combine(text)
        hasher.combine(colorScheme)
        hasher.combine(l10n.language)
        hasher.combine(OrbitTextScale.shared.factor)
        return hasher.finalize()
    }

    private static func buildCodeText(_ text: String) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 4
        return NSAttributedString(string: text, attributes: [
            .font: NSFont.orbitWikiCode,
            .foregroundColor: NSColor.orbitText1,
            .paragraphStyle: para,
        ])
    }

    private func docProseKey(items: [(index: Int, block: WikiDocBlock)], sectionKey: String) -> Int {
        var hasher = Hasher()
        hasher.combine(doc.slug)
        hasher.combine(sectionKey)
        hasher.combine(openNote?.n)
        hasher.combine(quoted)
        hasher.combine(added[sectionKey])
        hasher.combine(colorScheme)
        hasher.combine(l10n.language)
        hasher.combine(OrbitTextScale.shared.factor)
        for item in items {
            hasher.combine(item.index)
            hasher.combine(item.block.kind.rawValue)
            hasher.combine(item.block.text)
            for s in item.block.sentences ?? [] {
                hasher.combine(s.id)
                hasher.combine(s.text)
                hasher.combine(s.notes)
                hasher.combine(WikiDocLogic.mark(s)?.label)
            }
        }
        return hasher.finalize()
    }

    static func askRequest(at charIndex: Int, in ranges: [(range: NSRange, request: WikiChatAskRequest)]) -> WikiChatAskRequest? {
        if let hit = ranges.first(where: { NSLocationInRange(charIndex, $0.range) }) {
            return hit.request
        }
        if let edge = ranges.first(where: { charIndex == NSMaxRange($0.range) }) {
            return edge.request
        }
        return ranges.first?.request
    }

    /// Builds one coalesced `NSAttributedString` for a run of flowable `WikiDocBlock`s so desktop
    /// readers can select across subheadings, paragraphs, and bullets in one drag, while retaining
    /// per-block ranges for the right-click `Ask` menu.
    static func buildDocProse(
        items: [(index: Int, block: WikiDocBlock)],
        section: WikiDocSection,
        docSlug: String,
        docNumber: String?,
        notes: [Int: WikiDocFootnote],
        openNote: Int?,
        quoted: Set<String>,
        added: Set<String>,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> (attributed: NSAttributedString, askRanges: [(range: NSRange, request: WikiChatAskRequest)]) {
        let out = NSMutableAttributedString()
        var askRanges: [(NSRange, WikiChatAskRequest)] = []

        for (pos, entry) in items.enumerated() {
            let block = entry.block
            let blockStart = out.length
            let para = NSMutableParagraphStyle()
            para.lineSpacing = 7

            if block.kind == .heading {
                para.paragraphSpacingBefore = pos == 0 ? 0 : 22
                let text = (block.text ?? "").replacingOccurrences(of: "\n", with: "\u{2028}")
                out.append(NSAttributedString(string: text, attributes: [
                    .font: NSFont.orbitWikiSubHeading,
                    .foregroundColor: NSColor.orbitText1,
                    .paragraphStyle: para,
                ]))
            } else {
                para.paragraphSpacingBefore = pos == 0 ? 0 : 14
                if block.kind == .item {
                    let bullet = NSMutableAttributedString(string: "•", attributes: [
                        .font: NSFont.orbitWikiProse,
                        .foregroundColor: NSColor.orbitText2,
                    ])
                    let indentBase: CGFloat = 8
                    let tabStop = indentBase + ceil(bullet.size().width) + 8
                    para.firstLineHeadIndent = indentBase
                    para.headIndent = tabStop
                    para.tabStops = [NSTextTab(textAlignment: .left, location: tabStop, options: [:])]
                    para.defaultTabInterval = tabStop - indentBase
                    bullet.append(NSAttributedString(string: "\t", attributes: [
                        .font: NSFont.orbitWikiProse,
                        .orbitMarkerTab: true,
                    ]))
                    bullet.addAttribute(.paragraphStyle, value: para, range: NSRange(location: 0, length: bullet.length))
                    out.append(bullet)
                }
                appendDocSentences(
                    block: block,
                    sectionKey: section.key,
                    blockIndex: entry.index,
                    para: para,
                    notes: notes,
                    openNote: openNote,
                    quoted: quoted,
                    added: added,
                    l10n: l10n,
                    into: out
                )
                let blockEnd = out.length
                let sentences = (block.sentences ?? []).compactMap { sentence -> WikiChatLogic.AskSentence? in
                    guard let id = sentence.id, !id.isEmpty else { return nil }
                    return WikiChatLogic.AskSentence(id: id, section: section.key, text: sentence.text, notes: sentence.notes ?? [])
                }
                if !sentences.isEmpty, blockEnd > blockStart {
                    let req = WikiChatAskRequest(
                        docSlug: docSlug,
                        place: WikiChatLogic.place(doc: docNumber ?? docSlug, section: "\(section.number ?? 0)"),
                        sentences: sentences
                    )
                    askRanges.append((NSRange(location: blockStart, length: blockEnd - blockStart), req))
                }
            }

            if pos < items.count - 1 {
                let nlFont: NSFont = block.kind == .heading ? .orbitWikiSubHeading : .orbitWikiProse
                out.append(NSAttributedString(string: "\n", attributes: [.font: nlFont, .paragraphStyle: para]))
            }
        }
        return (out, askRanges)
    }

    private static func appendDocSentences(
        block: WikiDocBlock,
        sectionKey: String,
        blockIndex: Int,
        para: NSParagraphStyle,
        notes: [Int: WikiDocFootnote],
        openNote: Int?,
        quoted: Set<String>,
        added: Set<String>,
        l10n: OrbitL10n,
        into out: NSMutableAttributedString
    ) {
        let sentences = block.sentences ?? []
        for (s, sentence) in sentences.enumerated() {
            let mark = WikiDocLogic.mark(sentence)
            let words = NSMutableAttributedString()
            for segment in WikiArticleLogic.segments(sentence.text) {
                let piece = segment.text.replacingOccurrences(of: "\n", with: "\u{2028}")
                var attrs: [NSAttributedString.Key: Any] = [
                    .foregroundColor: NSColor.orbitText1,
                    .paragraphStyle: para,
                ]
                switch segment.kind {
                case .code:
                    attrs[.font] = NSFont.orbitWikiCode
                    attrs[.backgroundColor] = NSColor.orbitBgSunken
                case .strong:
                    attrs[.font] = NSFont.orbitWikiProseStrong
                case .text:
                    attrs[.font] = NSFont.orbitWikiProse
                }
                words.append(NSAttributedString(string: piece, attributes: attrs))
            }
            let fullWords = NSRange(location: 0, length: words.length)
            switch mark {
            case .unsourced?:
                words.addAttribute(.backgroundColor, value: NSColor.orbitWarningSolid.withAlphaComponent(0.14), range: fullWords)
            case .unverified?:
                words.addAttributes([
                    .underlineStyle: NSUnderlineStyle.single.rawValue,
                    .underlineColor: NSColor.orbitErrorSolid,
                ], range: fullWords)
            case .withdrawn?:
                words.addAttributes([
                    .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                    .strikethroughColor: NSColor.orbitText3,
                    .foregroundColor: NSColor.orbitText3,
                ], range: fullWords)
            case nil:
                break
            }
            if let openNote, sentence.notes?.contains(openNote) == true {
                words.addAttribute(.backgroundColor, value: NSColor.orbitBrandTint, range: fullWords)
            }
            if let id = sentence.id, quoted.contains(id) {
                words.addAttribute(.backgroundColor, value: NSColor.systemYellow.withAlphaComponent(0.32), range: fullWords)
            }
            if added.contains(WikiDocPage.sentenceKey(sentence.text)) {
                words.addAttributes([
                    .underlineStyle: NSUnderlineStyle.single.rawValue,
                    .underlineColor: NSColor.orbitSuccessSolid,
                ], range: fullWords)
            }
            out.append(words)

            for n in sentence.notes ?? [] {
                let color: NSColor = (notes[n]?.verdict != .verified && notes[n] != nil) ? .orbitErrorSolid : .orbitText2
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.orbitBadge,
                    .baselineOffset: CGFloat(6),
                    .foregroundColor: color,
                    .paragraphStyle: para,
                ]
                if let url = Self.url(n: n) { attrs[.link] = url }
                out.append(NSAttributedString(string: WikiDocCopy.noteLabel(n), attributes: attrs))
            }
            if let mark {
                let color = Self.nsMarkColor(mark)
                out.append(NSAttributedString(string: " ", attributes: [
                    .font: NSFont.orbitWikiProse,
                    .paragraphStyle: para,
                ]))
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.orbitBadgeSemibold,
                    .foregroundColor: color,
                    .backgroundColor: color.withAlphaComponent(0.14),
                    .paragraphStyle: para,
                ]
                if let url = Self.url(mark: WikiDocOpenMark(section: sectionKey, block: blockIndex, sentence: s)) {
                    attrs[.link] = url
                }
                out.append(NSAttributedString(string: " \(mark.label(l10n)) ", attributes: attrs))
            }
            if s < sentences.count - 1 {
                out.append(NSAttributedString(string: " ", attributes: [
                    .font: NSFont.orbitWikiProse,
                    .paragraphStyle: para,
                ]))
            }
        }
    }

    private static func nsMarkColor(_ mark: WikiDocLogic.Mark) -> NSColor {
        switch mark {
        case .unsourced: return .systemOrange
        case .unverified: return .systemRed
        case .withdrawn: return .secondaryLabelColor
        }
    }

    private func markNote(_ mark: WikiDocOpenMark) -> WikiDocLogic.MarkNote? {
        guard let sec = doc.sections?.first(where: { $0.key == mark.section }),
              let blocks = sec.blocks, mark.block < blocks.count,
              let sentences = blocks[mark.block].sentences, mark.sentence < sentences.count else { return nil }
        return WikiDocLogic.markNote(sentences[mark.sentence], section: sec, doc: doc, l10n: l10n, reader: model.teamReader)
    }

    private static func url(n: Int) -> URL? { URL(string: "orbit-footnote://note?n=\(n)") }

    private static func url(mark: WikiDocOpenMark) -> URL? {
        var parts = URLComponents()
        parts.scheme = "orbit-mark"
        parts.host = "mark"
        parts.queryItems = [URLQueryItem(name: "section", value: mark.section),
                            URLQueryItem(name: "block", value: String(mark.block)),
                            URLQueryItem(name: "sentence", value: String(mark.sentence))]
        return parts.url
    }

    private static func note(from url: URL) -> Int? {
        guard url.scheme == "orbit-footnote",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        return items.first { $0.name == "n" }?.value.flatMap(Int.init)
    }

    private static func mark(from url: URL) -> WikiDocOpenMark? {
        guard url.scheme == "orbit-mark",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard let section = value("section"), let block = value("block").flatMap(Int.init),
              let sentence = value("sentence").flatMap(Int.init) else { return nil }
        return WikiDocOpenMark(section: section, block: block, sentence: sentence)
    }

    // MARK: Footnotes & Entries

    @ViewBuilder
    private var footnotesSection: some View {
        if let footnotes = doc.footnotes, !footnotes.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiDocCopy.footnotes(l10n))
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiDocLogic.footnotesSummary(footnotes, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer(minLength: 0)
                }
                .padding(.top, 32)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                let shown = allFootnotes ? footnotes : Array(footnotes.prefix(WikiDocCopy.footnotesShown))
                ForEach(shown, id: \.n) { footnote in
                    footnoteRow(footnote)
                }
                if footnotes.count > shown.count {
                    Button(WikiArticleCopy.showMore(footnotes.count - shown.count, l10n: l10n)) { allFootnotes = true }
                        .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                        .padding(.top, 4)
                }
            }
        }
    }

    private func footnoteRow(_ footnote: WikiDocFootnote) -> some View {
        let entry = footnote.viaEntryId.flatMap { id in doc.entries?.first { $0.id == id } }
        let checked = footnote.verdict == .verified
        return MacWikiHoverRow(verticalPadding: 6, horizontalPadding: 6) {
            openNote = WikiDocOpenNote(n: footnote.n)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(footnote.n).")
                    .font(.orbitNote.monospacedDigit())
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(width: 26, alignment: .trailing)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(WikiDocCopy.footnoteKind(footnote.kind, l10n: l10n))
                            .font(.orbitBadge.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .foregroundStyle(footnote.kind.opensAtASessionRecord ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                            .background((footnote.kind.opensAtASessionRecord ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.fillMuted),
                                        in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        Text(WikiDocLogic.footnoteWhere(footnote, l10n: l10n))
                            .font(WikiDocLogic.isRepo(footnote) ? .orbitMono : .orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        Spacer(minLength: 6)
                        Text(WikiDocCopy.verdictList(footnote.verdict, l10n: l10n))
                            .font(.orbitLabel)
                            .foregroundStyle(checked ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.errorSolid)
                    }
                    Text(footnote.quote.map(WikiDocLogic.quoted) ?? WikiDocCopy.noQuoteGiven(l10n))
                        .font(.orbitNote)
                        .strikethrough(footnote.verdict == .notFound)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)
                    if let entry {
                        Text("via \(entry.title)\(WikiDocLogic.viaEntryStatus(entry, l10n: l10n, reader: model.teamReader).map { " · \($0)" } ?? "")")
                            .font(.orbitFine)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
    }

    @ViewBuilder
    private var entriesSection: some View {
        if let entries = doc.entries, !entries.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiDocCopy.entries(l10n))
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiDocCopy.entriesHint(entries.count, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer(minLength: 0)
                }
                .padding(.top, 34)
                ForEach(WikiDocLogic.entryGroups(entries, l10n: l10n)) { group in
                    entryGroupView(group)
                }
            }
        }
    }

    @ViewBuilder
    private func entryGroupView(_ group: WikiDocLogic.EntryGroup) -> some View {
        let all = expanded.contains(group.title)
        let cap = 5
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(group.title)
                    .font(.orbitListTitle.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text("\(group.entries.count)")
                    .font(.orbitLabel.weight(.semibold).monospacedDigit())
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Text(group.note)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.top, 8)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            ForEach(all ? group.entries : Array(group.entries.prefix(cap)), id: \.id) { entry in
                docEntryRow(entry)
            }
            if group.entries.count > cap && !all {
                Button(WikiArticleCopy.showMore(group.entries.count - cap, l10n: l10n)) { expanded.insert(group.title) }
                    .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                    .padding(.top, 2)
            }
        }
    }

    private func docEntryRow(_ entry: WikiDocViaEntry) -> some View {
        let gone = entry.status == .rejected || entry.status == .retired || entry.status == .superseded
        let line = gone ? WikiDocLogic.viaEntryNote(entry, doc: doc, l10n: l10n, reader: model.teamReader) : summaries[PublicID.storageKey(entry.id)]
        return MacWikiHoverRow(verticalPadding: 7, horizontalPadding: 6) {
            actions.openEntry(entry.id)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(entry.title)
                        .font(.orbitListTitle)
                        .strikethrough(gone)
                        .foregroundStyle(gone ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Text((entry.notes ?? []).map(WikiDocCopy.noteLabel).joined())
                        .font(.orbitBadge)
                        .foregroundStyle(OrbitTokens.Palette.brand)
                    Spacer(minLength: 8)
                    if gone, let status = entry.status {
                        WikiBadge(text: WikiCopy.statusLabel(status, l10n: l10n), tone: .muted)
                    } else if let trust = entry.trust, trust != .unknown {
                        WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
                    }
                }
                if let line, !line.isEmpty {
                    Text(line)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
    }
}

private final class MacWikiHeadingTops {
    var tops: [String: CGFloat] = [:]
    var page: CGRect?
    var sectionShown: String?
}

/// Retains the action closure for an AppKit `NSMenuItem` inserted into a `MacSelectableTextView`'s
/// right-click menu (used by `MacWikiDocPage` to preserve per-paragraph `Ask`).
private final class MacWikiContextMenuTarget: NSObject {
    private let action: () -> Void

    private init(_ action: @escaping () -> Void) {
        self.action = action
    }

    @objc private func invoke() { action() }

    static func makeItem(title: String, systemImage: String, action: @escaping () -> Void) -> NSMenuItem {
        let target = MacWikiContextMenuTarget(action)
        let item = NSMenuItem(title: title, action: #selector(invoke), keyEquivalent: "")
        item.target = target
        item.representedObject = target
        item.image = NSImage(systemSymbolName: systemImage, accessibilityDescription: title)
        return item
    }
}

// MARK: - Topic article page (before a plan is confirmed)

struct MacWikiArticlePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    let article: WikiArticle
    let entries: [WikiEntry]?
    var detail: (String) -> WikiEntryDetail? = { _ in nil }
    var actions = WikiArticleActions()

    @State private var open: WikiOpenNote?
    @State private var expanded: Set<String> = []
    private static let shownPerGroup = 4

    private var notes: [Int: WikiArticleFootnote] {
        Dictionary(article.footnotes.map { ($0.n, $0) }, uniquingKeysWith: { first, _ in first })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                MacWikiCrumb(items: crumbItems)
                Text(article.title ?? article.topic.title ?? article.topic.slug)
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 10)
                    .accessibilityAddTraits(.isHeader)
                WikiTagFlow(tags: tags)
                    .padding(.top, 12)
                Text(WikiArticleCopy.updated(generatedAt: article.generatedAt, ref: article.ref,
                                             entryCount: article.entryCount ?? 0, l10n: l10n))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 10)
                if !article.blocks.isEmpty {
                    let startsWithHeading = !(article.blocks.first?.heading?.isEmpty ?? true)
                    MacAttributedSelectableText(
                        attributedText: Self.buildArticleProse(blocks: article.blocks, open: open),
                        renderKey: articleProseKey(),
                        fillWidth: true
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, startsWithHeading ? 36 : 18)
                }

                if !article.footnotes.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(WikiArticleCopy.footnotes(l10n)).font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                        Text(WikiArticleCopy.entriesCited(article.footnotes.count, l10n: l10n)).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .padding(.top, 30)
                    Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.vertical, 6)
                    ForEach(article.footnotes, id: \.n) { footnote in
                        MacWikiHoverRow(verticalPadding: 5, horizontalPadding: 6) {
                            if let entry = footnote.entry { actions.openEntry(entry.id) }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("\(footnote.n).")
                                    .font(.orbitNote.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                    .frame(width: 24, alignment: .trailing)
                                if let entry = footnote.entry {
                                    Text(entry.title ?? entry.id)
                                        .font(.orbitListSubtitle)
                                        .foregroundStyle(OrbitTokens.Palette.text1)
                                        .lineLimit(1)
                                    Spacer(minLength: 8)
                                    Text(WikiCopy.kindLabel(entry.kind ?? .unknown, l10n: l10n))
                                        .font(.orbitLabel)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                    if let trust = entry.trust, trust != .unknown {
                                        WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
                                    }
                                } else {
                                    Text(WikiArticleCopy.footnoteGone(l10n))
                                        .font(.orbitListSubtitle)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                }
                            }
                        }
                        .disabled(footnote.entry == nil)
                        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                    }
                }

                let held = entries ?? []
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiArticleCopy.entries(l10n)).font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiArticleCopy.entriesHint(article.entryIds?.count ?? held.count, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .padding(.top, 32)
                if entries != nil && held.isEmpty {
                    Text(WikiArticleCopy.noTopicEntries(l10n))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 8)
                }
                ForEach(WikiArticleLogic.entryGroups(held, cited: article.footnotes.map(\.entryId), l10n: l10n)) { group in
                    articleEntryGroup(group)
                }
            }
            .frame(maxWidth: 760, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
        .environment(\.openURL, OpenURLAction { url in
            guard let note = Self.note(from: url) else { return .leaving(url) }
            open = note
            return .handled
        })
        .sheet(item: $open) { note in
            if let footnote = notes[note.n] {
                WikiFootnoteCard(footnote: footnote, detail: footnote.entry.flatMap { detail($0.id) }) { id in
                    open = nil
                    actions.openEntry(id)
                }
                .frame(minWidth: 420, minHeight: 260)
                .task { if let entry = footnote.entry { actions.readEntry(entry.id) } }
            }
        }
    }

    private var crumbItems: [MacWikiCrumb.Item] {
        var items = [MacWikiCrumb.Item(WikiCopy.title(l10n)) { model.nav.popToRoot() }]
        if let cat = article.topic.categoryTitle {
            items.append(MacWikiCrumb.Item(cat) { actions.openBrowse() })
        }
        let topicTitle = article.topic.title ?? article.topic.slug
        if article.part > 0 {
            items.append(MacWikiCrumb.Item(topicTitle) { actions.openArticle(article.topic.slug, 0) })
        } else {
            items.append(MacWikiCrumb.Item(topicTitle))
        }
        return items
    }

    private var tags: [WikiTag] {
        var out: [WikiTag] = []
        if let category = article.topic.categoryTitle { out.append(WikiTag(text: category, category: true)) }
        out.append(WikiTag(text: article.topic.title ?? article.topic.slug, category: false))
        for tag in WikiArticleLogic.kindTags((entries ?? []).map(\.kind), l10n: l10n) {
            out.append(WikiTag(text: tag, category: false))
        }
        return out
    }

    private func articleProseKey() -> Int {
        var hasher = Hasher()
        hasher.combine(article.topic.slug)
        hasher.combine(article.part)
        hasher.combine(open?.block)
        hasher.combine(open?.sentence)
        hasher.combine(open?.n)
        hasher.combine(colorScheme)
        hasher.combine(l10n.language)
        hasher.combine(OrbitTextScale.shared.factor)
        for block in article.blocks {
            hasher.combine(block.heading)
            for s in block.sentences {
                hasher.combine(s.text)
                hasher.combine(s.notes)
            }
        }
        return hasher.finalize()
    }

    /// Coalesces all `WikiArticleBlock` headings and paragraphs into one `NSAttributedString` so
    /// desktop readers can drag-select across an entire article in one gesture.
    static func buildArticleProse(blocks: [WikiArticleBlock], open: WikiOpenNote?) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for (index, block) in blocks.enumerated() {
            var precededByHeading = false
            if let heading = block.heading, !heading.isEmpty {
                let isFirst = out.length == 0
                if !isFirst {
                    let prevPara = out.attribute(.paragraphStyle, at: out.length - 1, effectiveRange: nil) as? NSParagraphStyle
                        ?? NSParagraphStyle.default
                    out.append(NSAttributedString(string: "\n", attributes: [
                        .font: NSFont.orbitWikiProse,
                        .paragraphStyle: prevPara,
                    ]))
                }
                let hPara = NSMutableParagraphStyle()
                hPara.lineSpacing = 4
                hPara.paragraphSpacingBefore = isFirst ? 0 : 32
                let cleanHeading = heading.replacingOccurrences(of: "\n", with: "\u{2028}")
                out.append(NSAttributedString(string: cleanHeading, attributes: [
                    .font: NSFont.orbitWikiSectionHeading,
                    .foregroundColor: NSColor.orbitText1,
                    .paragraphStyle: hPara,
                    .orbitSectionDivider: true,
                ]))
                precededByHeading = true
            }
            if out.length > 0 {
                let nlPara = out.attribute(.paragraphStyle, at: out.length - 1, effectiveRange: nil) as? NSParagraphStyle
                    ?? NSParagraphStyle.default
                let nlFont: NSFont = precededByHeading ? .orbitWikiSectionHeading : .orbitWikiProse
                out.append(NSAttributedString(string: "\n", attributes: [.font: nlFont, .paragraphStyle: nlPara]))
            }
            let para = NSMutableParagraphStyle()
            para.lineSpacing = 7
            para.paragraphSpacingBefore = out.length == 0 ? 0 : 14
            for (s, sentence) in block.sentences.enumerated() {
                let words = NSMutableAttributedString()
                for segment in WikiArticleLogic.segments(sentence.text) {
                    let piece = segment.text.replacingOccurrences(of: "\n", with: "\u{2028}")
                    var attrs: [NSAttributedString.Key: Any] = [
                        .foregroundColor: NSColor.orbitText1,
                        .paragraphStyle: para,
                    ]
                    switch segment.kind {
                    case .code:
                        attrs[.font] = NSFont.orbitWikiCode
                        attrs[.backgroundColor] = NSColor.orbitBgSunken
                    case .strong:
                        attrs[.font] = NSFont.orbitWikiProseStrong
                    case .text:
                        attrs[.font] = NSFont.orbitWikiProse
                    }
                    words.append(NSAttributedString(string: piece, attributes: attrs))
                }
                if open?.block == index && open?.sentence == s {
                    words.addAttribute(.backgroundColor, value: NSColor.orbitBrandTint,
                                       range: NSRange(location: 0, length: words.length))
                }
                out.append(words)
                for n in sentence.notes {
                    var attrs: [NSAttributedString.Key: Any] = [
                        .font: NSFont.orbitBadge,
                        .baselineOffset: CGFloat(6),
                        .foregroundColor: NSColor.orbitBrand,
                        .paragraphStyle: para,
                    ]
                    if let url = Self.url(n: n, block: index, sentence: s) { attrs[.link] = url }
                    out.append(NSAttributedString(string: WikiArticleCopy.noteLabel(n), attributes: attrs))
                }
                if s < block.sentences.count - 1 {
                    out.append(NSAttributedString(string: " ", attributes: [
                        .font: NSFont.orbitWikiProse,
                        .paragraphStyle: para,
                    ]))
                }
            }
        }
        return out
    }

    @ViewBuilder
    private func articleEntryGroup(_ group: WikiArticleLogic.EntryGroup) -> some View {
        let all = expanded.contains(group.title)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(group.title).font(.orbitListTitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                Text("\(group.entries.count)").font(.orbitLabel.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text3)
                Text(group.note).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
            }
            .padding(.top, 12)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            ForEach(all ? group.entries : Array(group.entries.prefix(Self.shownPerGroup))) { entry in
                MacWikiHoverRow(verticalPadding: 7, horizontalPadding: 6) {
                    actions.openEntry(entry.id)
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text(entry.displayTitle)
                                .font(.orbitListTitle)
                                .strikethrough(entry.isEnded)
                                .foregroundStyle(entry.isEnded ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            if let trust = entry.trust, trust != .unknown, !entry.isEnded {
                                WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
                            }
                        }
                        if let summary = entry.summary, !summary.isEmpty {
                            Text(summary).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2).lineLimit(1)
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            }
            if group.entries.count > Self.shownPerGroup {
                Button(all ? WikiArticleCopy.showLess(l10n) : WikiArticleCopy.showMore(group.entries.count - Self.shownPerGroup, l10n: l10n)) {
                    if all { expanded.remove(group.title) } else { expanded.insert(group.title) }
                }
                .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
            }
        }
    }

    private static func url(n: Int, block: Int, sentence: Int) -> URL? {
        URL(string: "orbit-footnote://note?n=\(n)&block=\(block)&sentence=\(sentence)")
    }

    private static func note(from url: URL) -> WikiOpenNote? {
        guard url.scheme == "orbit-footnote",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> Int? { items.first { $0.name == name }?.value.flatMap(Int.init) }
        guard let n = value("n"), let block = value("block"), let sentence = value("sentence") else { return nil }
        return WikiOpenNote(n: n, block: block, sentence: sentence)
    }
}

struct MacWikiTopicEntriesPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let title: String
    let entries: [WikiEntry]
    var actions = WikiArticleActions()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(title),
                ])
                Text(title)
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(WikiArticleCopy.noArticleYet(l10n))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                ForEach(WikiArticleLogic.entryGroups(entries, cited: [], l10n: l10n)) { group in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.title)
                            .font(.orbitCardTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .padding(.top, 12)
                        Divider().overlay(OrbitTokens.Palette.borderSubtle)
                        ForEach(group.entries) { entry in
                            MacWikiHoverRow(verticalPadding: 7, horizontalPadding: 6) {
                                actions.openEntry(entry.id)
                            } label: {
                                HStack(spacing: 8) {
                                    Text(entry.displayTitle)
                                        .font(.orbitListTitle)
                                        .foregroundStyle(OrbitTokens.Palette.text1)
                                        .lineLimit(1)
                                    Spacer(minLength: 8)
                                    if let trust = entry.trust, trust != .unknown {
                                        WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
                                    }
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                        }
                    }
                }
            }
            .frame(maxWidth: 760, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }
}

// MARK: - Browse by category (documents & articles)

struct MacWikiDocsBrowsePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let directory: WikiDocsDirectory
    var actions = WikiDocActions()
    var openSection: (String, String) -> Void = { _, _ in }

    private let twoColumns = [
        GridItem(.flexible(), spacing: 28, alignment: .top),
        GridItem(.flexible(), spacing: 28, alignment: .top),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(WikiArticleCopy.browse(l10n)),
                ])
                Text(WikiArticleCopy.browse(l10n))
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.top, 10)
                    .accessibilityAddTraits(.isHeader)
                Text(WikiDocLogic.browseSummary(directory, l10n: l10n).joined(separator: " · "))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 6)

                ForEach(directory.categories.filter { !($0.docs ?? []).isEmpty }, id: \.key) { category in
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text("\(category.number ?? 0)")
                                .font(.orbitWikiCatNum)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                            Text(category.title)
                                .font(.orbitWikiGroupHeading)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Text(WikiDocLogic.categoryLine(category, l10n: l10n))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                            Spacer(minLength: 0)
                        }
                        .padding(.top, 26)
                        .padding(.bottom, 8)
                        Divider().overlay(OrbitTokens.Palette.borderSubtle)
                        if let question = category.question, !question.isEmpty {
                            Text(question)
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .padding(.top, 6)
                        }
                        ForEach(category.docs ?? [], id: \.slug) { doc in
                            docBlock(doc)
                        }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func docBlock(_ doc: WikiDocsDirectory.Doc) -> some View {
        let line = WikiDocLogic.docLine(doc, l10n: l10n)
        let sections = doc.sections ?? []
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(doc.number ?? "")
                    .font(.orbitWikiRowNum)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                MacWikiLinkText(title: doc.title, font: .orbitListTitle.weight(.semibold),
                                defaultColor: OrbitTokens.Palette.brand) {
                    actions.openDoc(doc.slug)
                }
                Text(line.sections)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                if let state = line.state {
                    Text("· \(state.text)")
                        .font(.orbitLabel.weight(state == .needsReview ? .semibold : .regular))
                        .foregroundStyle(state == .needsReview ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.text3)
                }
                Spacer(minLength: 0)
            }
            if let question = doc.question, !question.isEmpty {
                Text(question)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineLimit(1)
            }
            if !sections.isEmpty {
                LazyVGrid(columns: twoColumns, alignment: .leading, spacing: 2) {
                    ForEach(sections, id: \.key) { section in
                        MacWikiBrowseLinkRow(
                            number: "\(section.number ?? 0)",
                            title: WikiArticleLogic.plainWords(section.title),
                            trailing: WikiDocCopy.sectionKind(section.kind, l10n: l10n),
                            muted: section.written == false
                        ) {
                            openSection(doc.slug, section.key)
                        }
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }
}

struct MacWikiArticlesBrowsePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let categories: [WikiArticleLogic.BrowseCategory]
    var actions = WikiArticleActions()

    private let twoColumns = [
        GridItem(.flexible(), spacing: 28, alignment: .top),
        GridItem(.flexible(), spacing: 28, alignment: .top),
    ]

    var body: some View {
        let totals = WikiArticleLogic.browseTotals(categories)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(WikiArticleCopy.browse(l10n)),
                ])
                Text(WikiArticleCopy.browse(l10n))
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.top, 10)
                Text(WikiArticleCopy.browseSummary(articles: totals.articles, topics: totals.topics, entries: totals.entries, l10n: l10n))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 6)
                if totals.articles == 0 {
                    Text(WikiArticleCopy.noArticles(l10n))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 20)
                }
                ForEach(categories) { category in
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(category.title)
                                .font(.orbitWikiGroupHeading)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Text(WikiArticleCopy.categorySummary(topics: category.topics, articles: category.articles, entries: category.entries, l10n: l10n))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                            Spacer(minLength: 0)
                        }
                        .padding(.top, 26)
                        .padding(.bottom, 8)
                        Divider().overlay(OrbitTokens.Palette.borderSubtle)
                        ForEach(category.rows) { row in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    if row.hasArticle {
                                        MacWikiLinkText(title: row.title, font: .orbitListTitle.weight(.semibold),
                                                        defaultColor: OrbitTokens.Palette.brand) {
                                            actions.openArticle(row.slug, 0)
                                        }
                                        Text(WikiArticleCopy.browseTopicLine(entries: row.entries, articles: row.articles, l10n: l10n))
                                            .font(.orbitLabel)
                                            .foregroundStyle(OrbitTokens.Palette.text3)
                                    } else {
                                        Text(row.title)
                                            .font(.orbitListTitle.weight(.semibold))
                                            .foregroundStyle(OrbitTokens.Palette.text1)
                                    }
                                    Spacer(minLength: 0)
                                }
                                if let desc = row.description, !desc.isEmpty {
                                    Text(desc).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2).lineLimit(1)
                                }
                                if !row.parts.isEmpty {
                                    LazyVGrid(columns: twoColumns, alignment: .leading, spacing: 2) {
                                        ForEach(row.parts, id: \.part) { part in
                                            MacWikiBrowseLinkRow(number: nil, title: part.title ?? "",
                                                                 trailing: WikiArticleCopy.count(part.entryCount ?? 0, l10n: l10n), muted: false) {
                                                actions.openArticle(row.slug, part.part)
                                            }
                                        }
                                    }
                                    .padding(.top, 4)
                                }
                            }
                            .padding(.vertical, 12)
                            .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                        }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }
}

private struct MacWikiBrowseLinkRow: View {
    let number: String?
    let title: String
    let trailing: String
    let muted: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let number {
                    Text(number)
                        .font(.orbitFine.monospacedDigit())
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(minWidth: 16, alignment: .trailing)
                }
                Text(title)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(hovering ? OrbitTokens.Palette.brand : (muted ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1))
                    .lineLimit(1)
                MacDottedLeader()
                Text(trailing)
                    .font(.orbitFine.monospacedDigit())
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

private struct MacDottedLeader: View {
    var body: some View {
        GeometryReader { geo in
            Path { path in
                let y = geo.size.height - 4
                path.move(to: CGPoint(x: 0, y: y))
                path.addLine(to: CGPoint(x: geo.size.width, y: y))
            }
            .stroke(OrbitTokens.Palette.border, style: StrokeStyle(lineWidth: 1, dash: [1, 3]))
        }
        .frame(minWidth: 12, maxHeight: 14)
    }
}

private struct MacWikiLinkText: View {
    let title: String
    let font: Font
    let defaultColor: Color
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(font)
                .foregroundStyle(defaultColor)
                .underline(hovering)
                .lineLimit(1)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

// MARK: - A–Z Index (documents & articles)

struct MacWikiDocsIndexPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let items: [WikiDocsIndex.Item]
    var actions = WikiDocActions()
    var openSection: (String, String) -> Void = { _, _ in }

    private let twoColumns = [
        GridItem(.flexible(), spacing: 28, alignment: .top),
        GridItem(.flexible(), spacing: 28, alignment: .top),
    ]

    var body: some View {
        let groups = WikiDocLogic.indexGroups(items)
        let present = Set(groups.map(\.letter))
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    MacWikiCrumb(items: [
                        .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                        .init(WikiArticleCopy.azIndex(l10n)),
                    ])
                    Text(WikiArticleCopy.azIndex(l10n))
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.top, 10)
                        .accessibilityAddTraits(.isHeader)
                    Text(WikiDocLogic.indexSummary(items, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 6)
                    MacWikiAZBar(present: present) { letter in
                        withAnimation { proxy.scrollTo("az-\(letter)", anchor: .top) }
                    }
                    .padding(.top, 16)

                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(group.letter)
                                    .font(.orbitWikiGroupHeading)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text("\(group.items.count)")
                                    .font(.orbitLabel.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Spacer(minLength: 0)
                            }
                            .padding(.top, 22)
                            .padding(.bottom, 6)
                            .id("az-\(group.letter)")
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            LazyVGrid(columns: twoColumns, alignment: .leading, spacing: 0) {
                                ForEach(group.items) { item in
                                    MacWikiAZRow(title: item.title, meta: WikiDocLogic.indexMeta(item, l10n: l10n), bold: item.kind == "doc") {
                                        if let key = item.sectionKey, item.kind == "section" {
                                            openSection(item.docSlug, key)
                                        } else {
                                            actions.openDoc(item.docSlug)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: 880, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.pageSide)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .background(OrbitTokens.Palette.bgBase)
        }
    }
}

struct MacWikiArticlesIndexPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let groups: [WikiArticleLogic.IndexGroup]
    let count: Int
    var actions = WikiArticleActions()

    private let twoColumns = [
        GridItem(.flexible(), spacing: 28, alignment: .top),
        GridItem(.flexible(), spacing: 28, alignment: .top),
    ]

    var body: some View {
        let present = Set(groups.map(\.letter))
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    MacWikiCrumb(items: [
                        .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                        .init(WikiArticleCopy.azIndex(l10n)),
                    ])
                    Text(WikiArticleCopy.azIndex(l10n))
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.top, 10)
                    Text(WikiArticleCopy.indexSummary(count, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 6)
                    MacWikiAZBar(present: present) { letter in
                        withAnimation { proxy.scrollTo("az-\(letter)", anchor: .top) }
                    }
                    .padding(.top, 16)
                    if count == 0 {
                        Text(WikiArticleCopy.noArticles(l10n))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .padding(.top, 20)
                    }
                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(group.letter)
                                    .font(.orbitWikiGroupHeading)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text("\(group.items.count)")
                                    .font(.orbitLabel.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Spacer(minLength: 0)
                            }
                            .padding(.top, 22)
                            .padding(.bottom, 6)
                            .id("az-\(group.letter)")
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            LazyVGrid(columns: twoColumns, alignment: .leading, spacing: 0) {
                                ForEach(Array(group.items.enumerated()), id: \.offset) { _, item in
                                    MacWikiAZRow(title: item.title ?? "", meta: WikiArticleLogic.indexMeta(item, l10n: l10n), bold: item.part == 0) {
                                        actions.openArticle(item.topic.slug, item.part)
                                    }
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: 880, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.pageSide)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .background(OrbitTokens.Palette.bgBase)
        }
    }
}

private struct MacWikiAZBar: View {
    let present: Set<String>
    let jump: (String) -> Void

    var body: some View {
        WikiFlowLayout(spacing: 4) {
            ForEach(WikiArticleLogic.indexLetters, id: \.self) { letter in
                if present.contains(letter) {
                    MacWikiAZChip(letter: letter) { jump(letter) }
                } else {
                    Text(letter)
                        .font(.orbitNote.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text4)
                        .frame(width: 26, height: 26)
                        .background(OrbitTokens.Palette.bgSunken,
                                    in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
                }
            }
        }
    }
}

private struct MacWikiAZChip: View {
    let letter: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(letter)
                .font(.orbitNote.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.brand)
                .frame(width: 26, height: 26)
                .background(hovering ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.bgBase,
                            in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(hovering ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.borderSubtle, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

private struct MacWikiAZRow: View {
    let title: String
    let meta: String
    let bold: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(.orbitWikiTocLabel.weight(bold ? .semibold : .regular))
                    .foregroundStyle(hovering ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text(meta)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
            .padding(.vertical, 6)
            .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

// MARK: - Plan pages

struct MacWikiPlanPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let state: WikiPlanState
    let shown: WikiPlanLogic.Shown?
    let base: WikiPlanLogic.Shown?
    let versions: [WikiPlanLogic.VersionRow]
    let jobCard: WikiPlanLogic.JobCard?
    let written: (written: Int, total: Int)?
    var busy = false
    var refused: [String: [WikiPlanGateError]] = [:]
    var actions = WikiPlanActions()

    private var open: WikiPlanJob? { WikiPlanLogic.openJob(state) }
    private var failed: WikiPlanJob? { WikiPlanLogic.failedJob(state) }
    private var inForce: Bool { shown?.status == .confirmed && state.confirmed?.version == shown?.version }
    private var changesBase: WikiPlanLogic.Shown? { state.confirmed.map(WikiPlanLogic.fromVersion) }

    private var metaLine: String {
        if let shown {
            return WikiPlanLogic.meta(shown, job: open ?? state.job, docs: inForce ? written : nil, reader: model.teamReader).joined(separator: " · ")
        }
        if let job = open ?? failed { return WikiPlanLogic.jobHead(job, l10n: l10n) }
        return WikiPlanCopy.none(l10n)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title(l10n)),
                ])
                // Desktop `.wk-pl-head`: title + version on left, actions on right, meta below.
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center, spacing: 10) {
                        Text(WikiPlanCopy.title(l10n))
                            .font(.orbitWikiDocTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .accessibilityAddTraits(.isHeader)
                        if let shown { versionMenu(shown) }
                        Spacer(minLength: 12)
                        if shown != nil || failed != nil {
                            HStack(spacing: 8) {
                                if shown?.status != .superseded {
                                    Button(action: actions.redraft) {
                                        Label(WikiPlanCopy.redraft(l10n), systemImage: "arrow.clockwise")
                                    }
                                    .buttonStyle(MacWebButtonStyle(kind: .bordered))
                                    .disabled(open != nil || busy)
                                }
                                if let shown, shown.status == .draft {
                                    Button(WikiPlanCopy.confirm(l10n)) { actions.confirm(shown.version) }
                                        .buttonStyle(MacWebButtonStyle(kind: .primary))
                                        .disabled(busy)
                                }
                                if let version = WikiPlanLogic.startOver(state) {
                                    Menu {
                                        Button(WikiPlanCopy.startOver(l10n)) { actions.startOver(version) }
                                    } label: {
                                        Image(systemName: "ellipsis")
                                            .font(.orbitListTitle)
                                            .foregroundStyle(OrbitTokens.Palette.text2)
                                            .frame(width: 32, height: 32)
                                            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                                                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                                            .contentShape(Rectangle())
                                    }
                                    .menuStyle(.button)
                                    .buttonStyle(.plain)
                                    .menuIndicator(.hidden)
                                    .disabled(busy)
                                    .accessibilityLabel(WikiPlanCopy.more(l10n))
                                }
                            }
                        }
                    }
                    Text(metaLine)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }

                if shown == nil && failed == nil && open == nil {
                    emptyCard
                }
                if let jobCard {
                    MacWikiCard {
                        WikiPlanJobCardView(card: jobCard, actions: actions)
                            .padding(16)
                    }
                }
                if let shown, shown.status == .draft {
                    MacWikiCard {
                        VStack(alignment: .leading, spacing: 8) {
                            WikiPlanGateView(gate: WikiPlanLogic.gate(shown, base: base, job: state.job, l10n: l10n))
                        }
                        .padding(16)
                    }
                }
                let proposals = state.proposals ?? []
                if let shown, shown.status != .superseded, !proposals.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 6) {
                            Text(WikiPlanCopy.changes(l10n))
                                .font(.orbitProjectCardTitle)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Text("\(proposals.count)")
                                .font(.orbitNote.monospacedDigit())
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        ForEach(proposals, id: \.id) { proposal in
                            MacWikiCard {
                                WikiPlanChangeCard(proposal: proposal,
                                                   change: WikiPlanLogic.change(proposal, base: changesBase, l10n: l10n),
                                                   acceptNote: WikiPlanLogic.acceptNote(state, op: WikiPlanLogic.change(proposal, base: changesBase, l10n: l10n).op, l10n: l10n),
                                                   refused: refused[proposal.id], busy: busy, actions: actions)
                                    .padding(16)
                            }
                        }
                    }
                }
                if let shown {
                    ForEach(shown.categories) { category in
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(alignment: .firstTextBaseline, spacing: 9) {
                                Text("\(category.number)")
                                    .font(.orbitWikiCatNum)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Text(category.title)
                                    .font(.orbitProjectCardTitle)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Spacer(minLength: 8)
                                Text(WikiPlanLogic.categoryLine(category, l10n: l10n))
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            .padding(.top, 8)
                            .padding(.bottom, 8)
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            ForEach(category.docs) { doc in
                                let missing = WikiPlanLogic.docMissing(shown, doc: doc).count
                                MacWikiHoverRow(verticalPadding: 10, horizontalPadding: 6) {
                                    actions.openDoc(doc.slug)
                                } label: {
                                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                                        Text(doc.number)
                                            .font(.orbitWikiRowNum)
                                            .foregroundStyle(OrbitTokens.Palette.text2)
                                            .frame(width: 34, alignment: .leading)
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack(spacing: 6) {
                                                Text(doc.title)
                                                    .font(.orbitListTitle.weight(.semibold))
                                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                                    .lineLimit(1)
                                                if doc.protected {
                                                    Image(systemName: "lock.fill")
                                                        .font(.orbitLabel)
                                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                                }
                                            }
                                            if !doc.question.isEmpty {
                                                Text(doc.question)
                                                    .font(.orbitNote)
                                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                                    .lineLimit(1)
                                            }
                                        }
                                        Spacer(minLength: 10)
                                        HStack(spacing: 8) {
                                            if missing > 0 {
                                                Text(WikiPlanCopy.notFoundCount(missing, l10n: l10n))
                                                    .font(.orbitLabel.weight(.semibold))
                                                    .foregroundStyle(OrbitTokens.Palette.warningSolid)
                                            }
                                            Text(WikiPlanLogic.docLine(doc, l10n: l10n))
                                                .font(.orbitLabel)
                                                .foregroundStyle(OrbitTokens.Palette.text3)
                                            Image(systemName: "chevron.right")
                                                .font(.orbitChevron)
                                                .foregroundStyle(OrbitTokens.Palette.text4)
                                        }
                                    }
                                }
                                .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func versionMenu(_ shown: WikiPlanLogic.Shown) -> some View {
        Menu {
            ForEach(versions) { row in
                Toggle(isOn: Binding(get: { row.version == shown.version }, set: { if $0 { actions.pickVersion(row.version) } })) {
                    Text("\(WikiPlanCopy.versionLabel(row.version)) · \(row.status.label(l10n))")
                    Text(row.note)
                }
            }
        } label: {
            HStack(spacing: 5) {
                Text(WikiPlanCopy.versionLabel(shown.version))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text("· \(shown.status.label(l10n))")
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                Image(systemName: "chevron.down")
                    .font(.orbitChevronFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
    }

    private var emptyCard: some View {
        MacWikiCard {
            VStack(spacing: 12) {
                Image(systemName: "list.bullet.rectangle")
                    .font(.orbitFigure)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Text(WikiPlanCopy.emptyTitle(l10n))
                    .font(.orbitHeader)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(WikiPlanCopy.emptyText(l10n))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 520)
                Button(WikiPlanCopy.draft(l10n), action: actions.draft)
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .disabled(busy)
                    .padding(.top, 4)
                Text(WikiPlanCopy.emptyNoteServer(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 520)
            }
            .padding(28)
            .frame(maxWidth: .infinity)
        }
    }
}

struct MacWikiPlanDocPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let shown: WikiPlanLogic.Shown
    let doc: WikiPlanLogic.ShownDoc
    var canEdit = false
    var actions = WikiPlanActions()

    @State private var allCovers = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title(l10n)) { model.nav.pop() },
                    .init("\(doc.number) \(doc.title)"),
                ])
                HStack(alignment: .center, spacing: 10) {
                    Text("\(doc.number) \(doc.title)")
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .fixedSize(horizontal: false, vertical: true)
                    if doc.protected {
                        Image(systemName: "lock.fill")
                            .font(.orbitGlyph)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    Spacer(minLength: 12)
                    if canEdit {
                        Button(WikiPlanCopy.edit(l10n)) { actions.editDoc(doc.slug) }
                            .buttonStyle(MacWebButtonStyle(kind: .bordered))
                    }
                }
                let missing = WikiPlanLogic.docMissing(shown, doc: doc).count
                (Text("\(WikiPlanCopy.versionLabel(shown.version)) · \(shown.status.label(l10n)) · ")
                    + (missing > 0 ? Text(WikiPlanCopy.notFoundCount(missing, l10n: l10n)).foregroundColor(OrbitTokens.Palette.warningSolid).bold() + Text(" · ") : Text(""))
                    + Text(WikiPlanLogic.docLine(doc, l10n: l10n)))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)

                MacWikiCard {
                    VStack(alignment: .leading, spacing: 10) {
                        kvRow(WikiPlanCopy.question(l10n)) {
                            Text(doc.question).font(.orbitListSubtitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                        }
                        kvRow(WikiPlanCopy.writtenFor(l10n)) { bullets(doc.audience) }
                        kvRow(WikiPlanCopy.covers(l10n)) {
                            let shownCovers = allCovers ? doc.scopeIn : Array(doc.scopeIn.prefix(4))
                            VStack(alignment: .leading, spacing: 3) {
                                bullets(shownCovers)
                                if doc.scopeIn.count > shownCovers.count {
                                    Button(WikiArticleCopy.moreArticles(doc.scopeIn.count - shownCovers.count, l10n: l10n)) { allCovers = true }
                                        .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                                }
                            }
                        }
                        if !doc.scopeOut.isEmpty {
                            let numbers = Dictionary(shown.docs.map { ($0.slug, $0.number) }, uniquingKeysWith: { first, _ in first })
                            kvRow(WikiPlanCopy.notCovered(l10n)) {
                                VStack(alignment: .leading, spacing: 3) {
                                    ForEach(Array(doc.scopeOut.enumerated()), id: \.offset) { _, out in
                                        (Text("• \(out.text)") + Text(out.docs.map { " → \(numbers[$0] ?? $0)" }.joined()).foregroundColor(OrbitTokens.Palette.brand))
                                            .font(.orbitListSubtitle)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                        }
                        kvRow(WikiPlanCopy.length(l10n)) { Text(WikiPlanCopy.chars(doc.length, l10n: l10n)).font(.orbitListSubtitle) }
                        kvRow(WikiPlanCopy.protected(l10n)) {
                            if doc.protected {
                                Label(WikiPlanCopy.protectedNote(l10n), systemImage: "lock.fill").font(.orbitListSubtitle)
                            } else {
                                Text(WikiPlanCopy.notProtectedNote(l10n)).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                        kvRow(WikiPlanCopy.drawsOn(l10n)) { Text(WikiPlanLogic.drawsOn(doc, l10n: l10n)).font(.orbitListSubtitle) }
                    }
                    .padding(18)
                }

                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        Text(WikiPlanCopy.sections(l10n))
                            .font(.orbitProjectCardTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Text("\(doc.sections.count)")
                            .font(.orbitNote.monospacedDigit())
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 8)
                    Divider().overlay(OrbitTokens.Palette.borderSubtle)
                    ForEach(Array(doc.sections.enumerated()), id: \.offset) { index, section in
                        MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 6) {
                            actions.openSection(doc.slug, index)
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text("\(index + 1)")
                                    .font(.orbitWikiRowNum)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                    .frame(width: 24, alignment: .trailing)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(section.title)
                                        .font(.orbitListTitle.weight(.medium))
                                        .foregroundStyle(OrbitTokens.Palette.text1)
                                    Text(WikiPlanLogic.sectionLine(section, l10n: l10n))
                                        .font(.orbitNote)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                }
                                Spacer(minLength: 8)
                                Image(systemName: "chevron.right")
                                    .font(.orbitChevron)
                                    .foregroundStyle(OrbitTokens.Palette.text4)
                            }
                        }
                        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func kvRow<V: View>(_ label: String, @ViewBuilder value: () -> V) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 104, alignment: .leading)
            value()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func bullets(_ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text("• \(line)")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct MacWikiPlanSectionPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let shown: WikiPlanLogic.Shown
    let doc: WikiPlanLogic.ShownDoc
    let index: Int
    var canEdit = false
    var actions = WikiPlanActions()

    private var section: WikiPlanLogic.ShownSection { doc.sections[index] }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title(l10n)) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title(l10n)) {
                        model.nav.pop()
                        model.nav.pop()
                    },
                    .init("\(doc.number) \(doc.title)") { model.nav.pop() },
                    .init("§\(index + 1)"),
                ])
                HStack(alignment: .center, spacing: 10) {
                    Text("§\(index + 1) \(section.title)")
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 12)
                    if canEdit {
                        Button(WikiPlanCopy.edit(l10n)) { actions.editSection(doc.slug, index) }
                            .buttonStyle(MacWebButtonStyle(kind: .bordered))
                    }
                }
                Text(WikiPlanLogic.sectionMeta(shown, section: section, l10n: l10n))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)

                MacWikiCard {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(WikiPlanCopy.covers(l10n))
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        Text(section.covers)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(16)
                }

                let sources = section.sources
                if !sources.docs.isEmpty {
                    sourceGroupCard(WikiPlanCopy.sourceDocs(l10n)) {
                        ForEach(Array(sources.docs.enumerated()), id: \.offset) { k, source in
                            sourceRow(source.path, detail: source.section.map { "§ \($0)" },
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "docs", at: k))
                        }
                    }
                }
                if !sources.code.isEmpty {
                    sourceGroupCard(WikiPlanCopy.sourceCode(l10n)) {
                        ForEach(Array(sources.code.enumerated()), id: \.offset) { k, source in
                            sourceRow(source.path, detail: source.symbols.isEmpty ? nil : source.symbols.joined(separator: " · "),
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "code", at: k))
                        }
                    }
                }
                if !sources.contracts.isEmpty {
                    sourceGroupCard(WikiPlanCopy.sourceContracts(l10n)) {
                        ForEach(Array(sources.contracts.enumerated()), id: \.offset) { k, path in
                            sourceRow(path, detail: nil,
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "contracts", at: k))
                        }
                    }
                }
                if let sessions = sources.sessions {
                    sourceGroupCard(WikiPlanCopy.sourceSessions(l10n)) {
                        VStack(alignment: .leading, spacing: 8) {
                            if !sessions.projects.isEmpty {
                                condRow(WikiPlanCopy.sessionProjects(l10n)) { chips(sessions.projects.map(\.title)) }
                            }
                            condRow(WikiPlanCopy.sessionTime(l10n)) { Text(WikiPlanCopy.time(since: sessions.since, until: sessions.until, l10n: l10n)) }
                            if !sessions.keywords.isEmpty { condRow(WikiPlanCopy.sessionKeywords(l10n)) { chips(sessions.keywords) } }
                            if !sessions.anchorPaths.isEmpty {
                                condRow(WikiPlanCopy.sessionAnchors(l10n)) {
                                    Text(sessions.anchorPaths.joined(separator: "\n")).font(.orbitMono)
                                }
                            }
                            if !sessions.entryKinds.isEmpty {
                                condRow(WikiPlanCopy.sessionKinds(l10n)) { Text(sessions.entryKinds.joined(separator: " · ")) }
                            }
                            if !sessions.topics.isEmpty {
                                condRow(WikiPlanCopy.sessionTopics(l10n)) { Text(sessions.topics.joined(separator: " · ")) }
                            }
                            if !sessions.evidence.isEmpty {
                                condRow(WikiPlanCopy.sessionEvidence(l10n)) {
                                    Text(sessions.evidence).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func sourceGroupCard<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 8) {
                Text(title)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text3)
                content()
            }
            .padding(16)
        }
    }

    private func sourceRow(_ path: String, detail: String?, found: Bool?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            (Text(path).font(.orbitMono).foregroundColor(OrbitTokens.Palette.text1)
                + Text(detail.map { " \($0)" } ?? "").foregroundColor(OrbitTokens.Palette.text2))
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if let found {
                Text(found ? WikiPlanCopy.found(l10n) : WikiPlanCopy.notFound(l10n))
                    .font(.orbitFine.weight(.semibold))
                    .foregroundStyle(found ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.warningSolid)
            }
        }
    }

    private func condRow<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(title)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 96, alignment: .leading)
            content()
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func chips(_ words: [String]) -> some View {
        WikiFlowLayout(spacing: 6) {
            ForEach(Array(words.enumerated()), id: \.offset) { _, word in
                Text(word)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(OrbitTokens.Palette.fillMuted, in: Capsule())
            }
        }
    }
}
#endif

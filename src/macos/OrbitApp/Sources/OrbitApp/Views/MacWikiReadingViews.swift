#if os(macOS)
import SwiftUI
import OrbitKit

// Desktop Wiki reading pages for macOS, matching the web's `@media (min-width: 961px)` layout:
// - Document & Article pages centered at max-width 760pt (`.wk-art-page`)
// - Browse, A–Z index & Plan pages centered at max-width 880pt (`.wk-page--reading > .wk-layout > .wk-main > *`)
// - Clickable breadcrumbs at the top (`Wiki › ...`), no phone `list.bullet` toolbar button
// - Clean `ScrollView` instead of raw macOS `List` chrome

// MARK: - Document page

struct MacWikiDocPage: View {
    @Environment(AppModel.self) private var model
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
        (doc.sections ?? []).flatMap { sec in
            (sec.blocks ?? []).enumerated().compactMap { b, block in
                (block.sentences ?? []).contains { WikiDocLogic.mark($0) != nil } ? "\(sec.key).\(b)" : nil
            }
        }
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
                        + WikiDocLogic.tags(doc).map { WikiTag(text: $0, category: false) })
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
        var items = [MacWikiCrumb.Item(WikiCopy.title) { model.nav.popToRoot() }]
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
                Text(WikiDocLogic.updatedParts(doc).joined(separator: " · "))
                    .foregroundStyle(OrbitTokens.Palette.text3)
                if let warn = WikiDocLogic.updatedWarn(doc) {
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
                (Text(WikiDocCopy.notWritten).bold() + Text(" ")
                    + Text(WikiDocLogic.notWrittenNote(written: written?.written, total: written?.total)))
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
                (Text(WikiDocCopy.needsReview).bold().foregroundColor(OrbitTokens.Palette.warningSolid)
                    + Text(" · ") + Text(WikiDocLogic.needsReviewText(doc)))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 12) {
                    WikiFlowLayout(spacing: 8) {
                        ForEach(WikiDocLogic.legend(doc), id: \.mark) { item in
                            HStack(spacing: 4) {
                                WikiDocMarkLabel(mark: item.mark)
                                Text(WikiArticleCopy.count(item.count))
                                    .font(.orbitNote)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }
                    }
                    Spacer(minLength: 8)
                    Button(WikiDocCopy.nextMarked) {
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
            scopeRow(WikiDocCopy.question) {
                Text(doc.question ?? "")
                    .font(.orbitListSubtitle.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let audience = doc.audience, !audience.isEmpty {
                scopeRow(WikiDocCopy.writtenFor) { scopeBullets(audience) }
            }
            if let covers = doc.scopeIn, !covers.isEmpty {
                scopeRow(WikiDocCopy.covers) { scopeBullets(covers) }
            }
            if let out = doc.scopeOut, !out.isEmpty {
                scopeRow(WikiDocCopy.notCovered) {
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
                                Text(WikiChatCopy.sectionUpdated)
                                    .font(.orbitBadge.weight(.semibold))
                                    .foregroundStyle(OrbitTokens.Palette.brand)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(OrbitTokens.Palette.brandTint, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                        if sec.stale == true {
                            Label(WikiDocCopy.rewritePending, systemImage: "arrow.triangle.2.circlepath")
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
                        Label(WikiChatCopy.cardWouldRewrite, systemImage: "pencil.line")
                            .font(.orbitBadge.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.brand)
                            .padding(.top, 4)
                    }

                    if sec.written == false {
                        Text(WikiDocCopy.sectionNotWritten)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .padding(.top, 6)
                    } else {
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(Array((sec.blocks ?? []).enumerated()), id: \.offset) { b, block in
                                blockView(block, section: sec, index: b)
                                    .id("\(sec.key).\(b)")
                            }
                        }
                        .padding(.top, 8)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func blockView(_ block: WikiDocBlock, section: WikiDocSection, index: Int) -> some View {
        switch block.kind {
        case .heading:
            Text(block.text ?? "")
                .font(.orbitWikiSubHeading)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .padding(.top, 8)
        case .code:
            ScrollView(.horizontal, showsIndicators: false) {
                Text(block.text ?? "")
                    .font(.orbitWikiCode)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .textSelection(.enabled)
                    .fixedSize()
                    .padding(14)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        case .diagram:
            WikiDiagram(source: block.text ?? "")
        case .item:
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("•").foregroundStyle(OrbitTokens.Palette.text2)
                Text(paragraph(block, section: section, index: index))
                    .font(.orbitWikiProse)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineSpacing(7)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            .padding(.leading, 8)
            .modifier(MacWikiDocAskModifier(request: askRequest(block, section: section), ask: actions.ask))
        default:
            Text(paragraph(block, section: section, index: index))
                .font(.orbitWikiProse)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineSpacing(7)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .modifier(MacWikiDocAskModifier(request: askRequest(block, section: section), ask: actions.ask))
        }
    }

    private func askRequest(_ block: WikiDocBlock, section: WikiDocSection) -> WikiChatAskRequest? {
        let sentences = (block.sentences ?? []).compactMap { sentence -> WikiChatLogic.AskSentence? in
            guard let id = sentence.id, !id.isEmpty else { return nil }
            return WikiChatLogic.AskSentence(id: id, section: section.key, text: sentence.text, notes: sentence.notes ?? [])
        }
        guard !sentences.isEmpty else { return nil }
        return WikiChatAskRequest(docSlug: doc.slug,
                                  place: WikiChatLogic.place(doc: doc.number ?? doc.slug, section: "\(section.number ?? 0)"),
                                  sentences: sentences)
    }

    private func paragraph(_ block: WikiDocBlock, section: WikiDocSection, index: Int) -> AttributedString {
        var out = AttributedString()
        for (s, sentence) in (block.sentences ?? []).enumerated() {
            let mark = WikiDocLogic.mark(sentence)
            var words = AttributedString()
            for segment in WikiArticleLogic.segments(sentence.text) {
                var run = AttributedString(segment.text)
                switch segment.kind {
                case .code:
                    run.inlinePresentationIntent = .code
                    run[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitWikiCode
                    run[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = OrbitTokens.Palette.bgSunken
                case .strong: run.inlinePresentationIntent = .stronglyEmphasized
                case .text:   break
                }
                words += run
            }
            switch mark {
            case .unsourced?:
                words[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = OrbitTokens.Palette.warningSolid.opacity(0.14)
            case .unverified?:
                words[AttributeScopes.SwiftUIAttributes.UnderlineStyleAttribute.self] = Text.LineStyle(pattern: .solid, color: OrbitTokens.Palette.errorSolid)
            case .withdrawn?:
                words[AttributeScopes.SwiftUIAttributes.StrikethroughStyleAttribute.self] = Text.LineStyle(pattern: .solid, color: OrbitTokens.Palette.text3)
                words[AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute.self] = OrbitTokens.Palette.text3
            case nil:
                break
            }
            if openNote.map({ sentence.notes?.contains($0.n) ?? false }) ?? false {
                words[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = OrbitTokens.Palette.brandTint
            }
            if let id = sentence.id, quoted.contains(id) {
                words[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = Color.yellow.opacity(0.32)
            }
            if added[section.key]?.contains(WikiDocPage.sentenceKey(sentence.text)) == true {
                words[AttributeScopes.SwiftUIAttributes.UnderlineStyleAttribute.self] = Text.LineStyle(pattern: .solid, color: OrbitTokens.Palette.successSolid)
            }
            out += words
            for n in sentence.notes ?? [] {
                var number = AttributedString(WikiDocCopy.noteLabel(n))
                number.link = Self.url(n: n)
                number[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitBadge
                number[AttributeScopes.SwiftUIAttributes.BaselineOffsetAttribute.self] = 6
                if let note = notes[n], note.verdict != .verified {
                    number[AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute.self] = OrbitTokens.Palette.errorSolid
                } else {
                    number[AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute.self] = OrbitTokens.Palette.text2
                }
                out += number
            }
            if let mark {
                var label = AttributedString(" \(mark.label) ")
                label.link = Self.url(mark: WikiDocOpenMark(section: section.key, block: index, sentence: s))
                label[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitBadge.weight(.semibold)
                label[AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute.self] = WikiDocMarkLabel.color(mark)
                label[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = WikiDocMarkLabel.color(mark).opacity(0.14)
                out += AttributedString(" ")
                out += label
            }
            out += AttributedString(" ")
        }
        return out
    }

    private func markNote(_ mark: WikiDocOpenMark) -> WikiDocLogic.MarkNote? {
        guard let sec = doc.sections?.first(where: { $0.key == mark.section }),
              let blocks = sec.blocks, mark.block < blocks.count,
              let sentences = blocks[mark.block].sentences, mark.sentence < sentences.count else { return nil }
        return WikiDocLogic.markNote(sentences[mark.sentence], section: sec, doc: doc)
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
                    Text(WikiDocCopy.footnotes)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiDocLogic.footnotesSummary(footnotes))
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
                    Button(WikiArticleCopy.showMore(footnotes.count - shown.count)) { allFootnotes = true }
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
                        Text(WikiDocCopy.footnoteKind(footnote.kind))
                            .font(.orbitBadge.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .foregroundStyle(footnote.kind.opensAtASessionRecord ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                            .background((footnote.kind.opensAtASessionRecord ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.fillMuted),
                                        in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        Text(WikiDocLogic.footnoteWhere(footnote))
                            .font(WikiDocLogic.isRepo(footnote) ? .orbitMono : .orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        Spacer(minLength: 6)
                        Text(WikiDocCopy.verdictList(footnote.verdict))
                            .font(.orbitLabel)
                            .foregroundStyle(checked ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.errorSolid)
                    }
                    Text(footnote.quote.map(WikiDocLogic.quoted) ?? WikiDocCopy.noQuoteGiven)
                        .font(.orbitNote)
                        .strikethrough(footnote.verdict == .notFound)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)
                    if let entry {
                        Text("via \(entry.title)\(WikiDocLogic.viaEntryStatus(entry).map { " · \($0)" } ?? "")")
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
                    Text(WikiDocCopy.entries)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiDocCopy.entriesHint(entries.count))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer(minLength: 0)
                }
                .padding(.top, 34)
                ForEach(WikiDocLogic.entryGroups(entries)) { group in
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
                Button(WikiArticleCopy.showMore(group.entries.count - cap)) { expanded.insert(group.title) }
                    .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                    .padding(.top, 2)
            }
        }
    }

    private func docEntryRow(_ entry: WikiDocViaEntry) -> some View {
        let gone = entry.status == .rejected || entry.status == .retired || entry.status == .superseded
        let line = gone ? WikiDocLogic.viaEntryNote(entry, doc: doc) : summaries[PublicID.storageKey(entry.id)]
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
                        WikiBadge(text: WikiCopy.statusLabel(status), tone: .muted)
                    } else if let trust = entry.trust, trust != .unknown {
                        WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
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

private struct MacWikiDocAskModifier: ViewModifier {
    let request: WikiChatAskRequest?
    let ask: ((WikiChatAskRequest) -> Void)?

    func body(content: Content) -> some View {
        if let request, let ask {
            content.contextMenu {
                Button { ask(request) } label: {
                    Label(WikiChatCopy.ask, systemImage: "ellipsis.bubble")
                }
            }
        } else {
            content
        }
    }
}

// MARK: - Topic article page (before a plan is confirmed)

struct MacWikiArticlePage: View {
    @Environment(AppModel.self) private var model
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
                                             entryCount: article.entryCount ?? 0))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 10)
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(Array(article.blocks.enumerated()), id: \.offset) { index, block in
                        VStack(alignment: .leading, spacing: 8) {
                            if let heading = block.heading, !heading.isEmpty {
                                Text(heading)
                                    .font(.orbitWikiSectionHeading)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                    .padding(.top, 18)
                                    .padding(.bottom, 6)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                            }
                            Text(paragraph(block, index: index))
                                .font(.orbitWikiProse)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                                .lineSpacing(7)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                }
                .padding(.top, 18)

                if !article.footnotes.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(WikiArticleCopy.footnotes).font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                        Text(WikiArticleCopy.entriesCited(article.footnotes.count)).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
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
                                    Text(WikiCopy.kindLabel(entry.kind ?? .unknown))
                                        .font(.orbitLabel)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                    if let trust = entry.trust, trust != .unknown {
                                        WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
                                    }
                                } else {
                                    Text(WikiArticleCopy.footnoteGone)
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
                    Text(WikiArticleCopy.entries).font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiArticleCopy.entriesHint(article.entryIds?.count ?? held.count))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .padding(.top, 32)
                if entries != nil && held.isEmpty {
                    Text(WikiArticleCopy.noTopicEntries)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 8)
                }
                ForEach(WikiArticleLogic.entryGroups(held, cited: article.footnotes.map(\.entryId))) { group in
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
        var items = [MacWikiCrumb.Item(WikiCopy.title) { model.nav.popToRoot() }]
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
        for tag in WikiArticleLogic.kindTags((entries ?? []).map(\.kind)) {
            out.append(WikiTag(text: tag, category: false))
        }
        return out
    }

    private func paragraph(_ block: WikiArticleBlock, index: Int) -> AttributedString {
        var out = AttributedString()
        for (s, sentence) in block.sentences.enumerated() {
            var words = AttributedString()
            for segment in WikiArticleLogic.segments(sentence.text) {
                var run = AttributedString(segment.text)
                switch segment.kind {
                case .code:
                    run.inlinePresentationIntent = .code
                    run[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitWikiCode
                    run[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = OrbitTokens.Palette.bgSunken
                case .strong: run.inlinePresentationIntent = .stronglyEmphasized
                case .text:   break
                }
                words += run
            }
            if open?.block == index && open?.sentence == s {
                words[AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = OrbitTokens.Palette.brandTint
            }
            out += words
            for n in sentence.notes {
                var mark = AttributedString(WikiArticleCopy.noteLabel(n))
                mark.link = Self.url(n: n, block: index, sentence: s)
                mark[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitBadge
                mark[AttributeScopes.SwiftUIAttributes.BaselineOffsetAttribute.self] = 6
                out += mark
            }
            out += AttributedString(" ")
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
                                WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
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
                Button(all ? WikiArticleCopy.showLess : WikiArticleCopy.showMore(group.entries.count - Self.shownPerGroup)) {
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
    @Environment(AppModel.self) private var model
    let title: String
    let entries: [WikiEntry]
    var actions = WikiArticleActions()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(title),
                ])
                Text(title)
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(WikiArticleCopy.noArticleYet)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                ForEach(WikiArticleLogic.entryGroups(entries, cited: [])) { group in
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
                                        WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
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
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(WikiArticleCopy.browse),
                ])
                Text(WikiArticleCopy.browse)
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.top, 10)
                    .accessibilityAddTraits(.isHeader)
                Text(WikiDocLogic.browseSummary(directory).joined(separator: " · "))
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
                            Text(WikiDocLogic.categoryLine(category))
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
        let line = WikiDocLogic.docLine(doc)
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
                            trailing: WikiDocCopy.sectionKind(section.kind),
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
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(WikiArticleCopy.browse),
                ])
                Text(WikiArticleCopy.browse)
                    .font(.orbitWikiDocTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.top, 10)
                Text(WikiArticleCopy.browseSummary(articles: totals.articles, topics: totals.topics, entries: totals.entries))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.top, 6)
                if totals.articles == 0 {
                    Text(WikiArticleCopy.noArticles)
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
                            Text(WikiArticleCopy.categorySummary(topics: category.topics, articles: category.articles, entries: category.entries))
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
                                        Text(WikiArticleCopy.browseTopicLine(entries: row.entries, articles: row.articles))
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
                                                                 trailing: WikiArticleCopy.count(part.entryCount ?? 0), muted: false) {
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
                        .init(WikiCopy.title) { model.nav.popToRoot() },
                        .init(WikiArticleCopy.azIndex),
                    ])
                    Text(WikiArticleCopy.azIndex)
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.top, 10)
                        .accessibilityAddTraits(.isHeader)
                    Text(WikiDocLogic.indexSummary(items))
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
                                    MacWikiAZRow(title: item.title, meta: WikiDocLogic.indexMeta(item), bold: item.kind == "doc") {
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
                        .init(WikiCopy.title) { model.nav.popToRoot() },
                        .init(WikiArticleCopy.azIndex),
                    ])
                    Text(WikiArticleCopy.azIndex)
                        .font(.orbitWikiDocTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.top, 10)
                    Text(WikiArticleCopy.indexSummary(count))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 6)
                    MacWikiAZBar(present: present) { letter in
                        withAnimation { proxy.scrollTo("az-\(letter)", anchor: .top) }
                    }
                    .padding(.top, 16)
                    if count == 0 {
                        Text(WikiArticleCopy.noArticles)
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
                                    MacWikiAZRow(title: item.title ?? "", meta: WikiArticleLogic.indexMeta(item), bold: item.part == 0) {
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
            return WikiPlanLogic.meta(shown, job: open ?? state.job, docs: inForce ? written : nil).joined(separator: " · ")
        }
        if let job = open ?? failed { return WikiPlanLogic.jobHead(job) }
        return WikiPlanCopy.none
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MacWikiCrumb(items: [
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title),
                ])
                // Desktop `.wk-pl-head`: title + version on left, actions on right, meta below.
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center, spacing: 10) {
                        Text(WikiPlanCopy.title)
                            .font(.orbitWikiDocTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .accessibilityAddTraits(.isHeader)
                        if let shown { versionMenu(shown) }
                        Spacer(minLength: 12)
                        if shown != nil || failed != nil {
                            HStack(spacing: 8) {
                                if shown?.status != .superseded {
                                    Button(action: actions.redraft) {
                                        Label(WikiPlanCopy.redraft, systemImage: "arrow.clockwise")
                                    }
                                    .buttonStyle(MacWebButtonStyle(kind: .bordered))
                                    .disabled(open != nil || busy)
                                }
                                if let shown, shown.status == .draft {
                                    Button(WikiPlanCopy.confirm) { actions.confirm(shown.version) }
                                        .buttonStyle(MacWebButtonStyle(kind: .primary))
                                        .disabled(busy)
                                }
                                if let version = WikiPlanLogic.startOver(state) {
                                    Menu {
                                        Button(WikiPlanCopy.startOver) { actions.startOver(version) }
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
                                    .accessibilityLabel(WikiPlanCopy.more)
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
                            WikiPlanGateView(gate: WikiPlanLogic.gate(shown, base: base, job: state.job))
                        }
                        .padding(16)
                    }
                }
                let proposals = state.proposals ?? []
                if let shown, shown.status != .superseded, !proposals.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 6) {
                            Text(WikiPlanCopy.changes)
                                .font(.orbitProjectCardTitle)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Text("\(proposals.count)")
                                .font(.orbitNote.monospacedDigit())
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        ForEach(proposals, id: \.id) { proposal in
                            MacWikiCard {
                                WikiPlanChangeCard(proposal: proposal,
                                                   change: WikiPlanLogic.change(proposal, base: changesBase),
                                                   acceptNote: WikiPlanLogic.acceptNote(state, op: WikiPlanLogic.change(proposal, base: changesBase).op),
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
                                Text(WikiPlanLogic.categoryLine(category))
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
                                                Text(WikiPlanCopy.notFoundCount(missing))
                                                    .font(.orbitLabel.weight(.semibold))
                                                    .foregroundStyle(OrbitTokens.Palette.warningSolid)
                                            }
                                            Text(WikiPlanLogic.docLine(doc))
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
                    Text("\(WikiPlanCopy.versionLabel(row.version)) · \(row.status.label)")
                    Text(row.note)
                }
            }
        } label: {
            HStack(spacing: 5) {
                Text(WikiPlanCopy.versionLabel(shown.version))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text("· \(shown.status.label)")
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
                Text(WikiPlanCopy.emptyTitle)
                    .font(.orbitHeader)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(WikiPlanCopy.emptyText)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 520)
                Button(WikiPlanCopy.draft, action: actions.draft)
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .disabled(busy)
                    .padding(.top, 4)
                Text(WikiPlanCopy.emptyNoteServer)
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
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title) { model.nav.pop() },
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
                        Button(WikiPlanCopy.edit) { actions.editDoc(doc.slug) }
                            .buttonStyle(MacWebButtonStyle(kind: .bordered))
                    }
                }
                let missing = WikiPlanLogic.docMissing(shown, doc: doc).count
                (Text("\(WikiPlanCopy.versionLabel(shown.version)) · \(shown.status.label) · ")
                    + (missing > 0 ? Text(WikiPlanCopy.notFoundCount(missing)).foregroundColor(OrbitTokens.Palette.warningSolid).bold() + Text(" · ") : Text(""))
                    + Text(WikiPlanLogic.docLine(doc)))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)

                MacWikiCard {
                    VStack(alignment: .leading, spacing: 10) {
                        kvRow(WikiPlanCopy.question) {
                            Text(doc.question).font(.orbitListSubtitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                        }
                        kvRow(WikiPlanCopy.writtenFor) { bullets(doc.audience) }
                        kvRow(WikiPlanCopy.covers) {
                            let shownCovers = allCovers ? doc.scopeIn : Array(doc.scopeIn.prefix(4))
                            VStack(alignment: .leading, spacing: 3) {
                                bullets(shownCovers)
                                if doc.scopeIn.count > shownCovers.count {
                                    Button(WikiArticleCopy.moreArticles(doc.scopeIn.count - shownCovers.count)) { allCovers = true }
                                        .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                                }
                            }
                        }
                        if !doc.scopeOut.isEmpty {
                            let numbers = Dictionary(shown.docs.map { ($0.slug, $0.number) }, uniquingKeysWith: { first, _ in first })
                            kvRow(WikiPlanCopy.notCovered) {
                                VStack(alignment: .leading, spacing: 3) {
                                    ForEach(Array(doc.scopeOut.enumerated()), id: \.offset) { _, out in
                                        (Text("• \(out.text)") + Text(out.docs.map { " → \(numbers[$0] ?? $0)" }.joined()).foregroundColor(OrbitTokens.Palette.brand))
                                            .font(.orbitListSubtitle)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                        }
                        kvRow(WikiPlanCopy.length) { Text(WikiPlanCopy.chars(doc.length)).font(.orbitListSubtitle) }
                        kvRow(WikiPlanCopy.protected) {
                            if doc.protected {
                                Label(WikiPlanCopy.protectedNote, systemImage: "lock.fill").font(.orbitListSubtitle)
                            } else {
                                Text(WikiPlanCopy.notProtectedNote).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                        kvRow(WikiPlanCopy.drawsOn) { Text(WikiPlanLogic.drawsOn(doc)).font(.orbitListSubtitle) }
                    }
                    .padding(18)
                }

                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        Text(WikiPlanCopy.sections)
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
                                    Text(WikiPlanLogic.sectionLine(section))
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
                    .init(WikiCopy.title) { model.nav.popToRoot() },
                    .init(WikiPlanCopy.title) {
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
                        Button(WikiPlanCopy.edit) { actions.editSection(doc.slug, index) }
                            .buttonStyle(MacWebButtonStyle(kind: .bordered))
                    }
                }
                Text(WikiPlanLogic.sectionMeta(shown, section: section))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)

                MacWikiCard {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(WikiPlanCopy.covers)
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
                    sourceGroupCard(WikiPlanCopy.sourceDocs) {
                        ForEach(Array(sources.docs.enumerated()), id: \.offset) { k, source in
                            sourceRow(source.path, detail: source.section.map { "§ \($0)" },
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "docs", at: k))
                        }
                    }
                }
                if !sources.code.isEmpty {
                    sourceGroupCard(WikiPlanCopy.sourceCode) {
                        ForEach(Array(sources.code.enumerated()), id: \.offset) { k, source in
                            sourceRow(source.path, detail: source.symbols.isEmpty ? nil : source.symbols.joined(separator: " · "),
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "code", at: k))
                        }
                    }
                }
                if !sources.contracts.isEmpty {
                    sourceGroupCard(WikiPlanCopy.sourceContracts) {
                        ForEach(Array(sources.contracts.enumerated()), id: \.offset) { k, path in
                            sourceRow(path, detail: nil,
                                      found: WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "contracts", at: k))
                        }
                    }
                }
                if let sessions = sources.sessions {
                    sourceGroupCard(WikiPlanCopy.sourceSessions) {
                        VStack(alignment: .leading, spacing: 8) {
                            if !sessions.projects.isEmpty {
                                condRow(WikiPlanCopy.sessionProjects) { chips(sessions.projects.map(\.title)) }
                            }
                            condRow(WikiPlanCopy.sessionTime) { Text(WikiPlanCopy.time(since: sessions.since, until: sessions.until)) }
                            if !sessions.keywords.isEmpty { condRow(WikiPlanCopy.sessionKeywords) { chips(sessions.keywords) } }
                            if !sessions.anchorPaths.isEmpty {
                                condRow(WikiPlanCopy.sessionAnchors) {
                                    Text(sessions.anchorPaths.joined(separator: "\n")).font(.orbitMono)
                                }
                            }
                            if !sessions.entryKinds.isEmpty {
                                condRow(WikiPlanCopy.sessionKinds) { Text(sessions.entryKinds.joined(separator: " · ")) }
                            }
                            if !sessions.topics.isEmpty {
                                condRow(WikiPlanCopy.sessionTopics) { Text(sessions.topics.joined(separator: " · ")) }
                            }
                            if !sessions.evidence.isEmpty {
                                condRow(WikiPlanCopy.sessionEvidence) {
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
                Text(found ? WikiPlanCopy.found : WikiPlanCopy.notFound)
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

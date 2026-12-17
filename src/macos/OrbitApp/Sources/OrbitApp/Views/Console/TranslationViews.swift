import SwiftUI
import OrbitKit

// Settings › Translation in a conversation (board docs/mocks/session-translation/01-board.png,
// frames 4–6 and 8): the line under a translated message with its per-message Show original, the
// "Translating…" and "Translates when the reply is done" chips, and the failure rows with Retry /
// Send as written / Cancel. What each line says is `SessionTranslation.userFoot` / `replyFoot` in OrbitKit, where it
// is tested; these only draw it and call the console's doors.

/// What the open conversation can do about a translation, provided by `ConsoleView`. `on` is the
/// account's switch with the server able to translate: a reply streaming then is greyed (2A).
struct TranslationActions: Equatable {
    var on: Bool
    /// "Show both languages" (02-bilingual.png): a translated message also shows its English, and its
    /// foot loses the flip. Off is today's UI.
    var bilingual: Bool = false
    /// "Agents work in": the language that text is in, named by the foot and the collapsed press.
    var agentLanguage: TranslationLanguage = .agentDefault
    var retryTurn: (String) -> Void
    var sendAsWritten: (String) -> Void
    /// Withdraw a held message that failed to translate; its words and files go back to the composer.
    var cancelTurn: (UserBubble) -> Void
    var retryReply: (Int) -> Void
    /// Identity of the console that owns these closures so SwiftUI's environment diff does not
    /// invalidate every visible bubble on every streaming publish.
    var consoleID: ObjectIdentifier? = nil

    static func == (lhs: TranslationActions, rhs: TranslationActions) -> Bool {
        lhs.consoleID == rhs.consoleID
            && lhs.on == rhs.on
            && lhs.bilingual == rhs.bilingual
            && lhs.agentLanguage == rhs.agentLanguage
    }
}

private struct TranslationActionsKey: EnvironmentKey {
    static let defaultValue: TranslationActions? = nil
}

extension EnvironmentValues {
    var translationActions: TranslationActions? {
        get { self[TranslationActionsKey.self] }
        set { self[TranslationActionsKey.self] = newValue }
    }
}

extension View {
    /// Settings › Translation for everything drawn off `console`: an answered question keeps the language its card was
    /// in, and a translated message's foot can do what frames 4–6 say. Every view that hosts a console's transcript
    /// gives it — the session page and the panels (a schedule's run, a wiki or Drive chat) alike.
    func sessionTranslation(_ console: ConsoleModel, user: User?) -> some View {
        environment(\.questionTranslations, console.questionTranslations)
            .environment(\.translationActions, TranslationActions(
                on: SessionTranslation.isOn(user),
                bilingual: SessionTranslation.bilingual(user?.preferences),
                agentLanguage: SessionTranslation.agentLanguage(user?.preferences),
                retryTurn: { id in Task { await console.retryTurnTranslation(id) } },
                sendAsWritten: { id in Task { await console.sendTurnAsWritten(id) } },
                cancelTurn: { bubble in Task { await console.cancelUntranslated(bubble) } },
                retryReply: { seq in Task { await console.retryReplyTranslation(seq) } },
                consoleID: ObjectIdentifier(console)))
    }
}

/// One line of foot parts: words, a grey chip, or link-styled presses, separated by "·".
struct TranslationFootView: View {
    let parts: [SessionTranslation.FootPart]
    var alignment: HorizontalAlignment = .leading
    let onAction: (SessionTranslation.FootAction) -> Void

    /// A failure's line, whatever its sentence: only a failure offers Retry.
    private var failed: Bool {
        parts.contains {
            if case .action(_, let action) = $0 { return action == .retryTurn || action == .retryReply }
            return false
        }
    }

    var body: some View {
        if !parts.isEmpty {
            // One line while it fits. A reason's sentence (policy board docs/ux/translation-failure-policy.html,
            // frame 7) can be longer than the column: then the sentence wraps on its own lines, with its
            // presses on the line under it, all of it under the bubble rather than cut off.
            ViewThatFits(in: .horizontal) {
                row(parts).fixedSize(horizontal: true, vertical: false)
                wrapped
            }
            .font(.orbitMeta)
        }
    }

    /// The words wrapped, then "Retry · Send as written · Cancel" on a line of their own.
    private var wrapped: some View {
        let words = parts.filter { if case .action = $0 { return false } else { return true } }
        let presses = parts.filter { if case .action = $0 { return true } else { return false } }
        return VStack(alignment: alignment, spacing: 2) {
            ForEach(Array(words.enumerated()), id: \.offset) { _, part in
                if case .text(let w) = part {
                    Text(w).foregroundStyle(failed ? Color.red : Color.secondary)
                        .multilineTextAlignment(alignment == .trailing ? .trailing : .leading)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    row([part])
                }
            }
            if !presses.isEmpty { row(presses).fixedSize(horizontal: true, vertical: false) }
        }
        .accessibilityIdentifier("translation.foot.wrapped")
    }

    private func row(_ parts: [SessionTranslation.FootPart]) -> some View {
        HStack(spacing: 4) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, part in
                if i > 0, !isChip(part) { Text("·").foregroundStyle(.tertiary) }
                switch part {
                case .text(let words):
                    Text(words).foregroundStyle(failed ? Color.red : Color.secondary)
                case .chip(let words):
                    Text(words)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                case .action(let label, let action):
                    Button { onAction(action) } label: { Text(label).underline() }
                        .buttonStyle(.plain)
                        .foregroundStyle(failed ? Color.red : Color.secondary)
                        .contentShape(Rectangle())
                }
            }
        }
        .lineLimit(1)
    }

    private func isChip(_ part: SessionTranslation.FootPart) -> Bool {
        if case .chip = part { return true }
        return false
    }
}

/// "Show both languages", interleaved (docs/mocks/session-translation/03-interleaved.png): a reply
/// drawn pair by pair — each block in the owner's language, its original right under it, a size
/// smaller and grey, no divider inside a pair and the usual block gap between pairs. An item's
/// original sits under its own words, indented with them; a heading's under the heading, in the
/// regular weight. Code, tables and images are drawn once, from the translation. Never collapsed.
///
/// A block that is nothing but a reference to a task is drawn as its card, as anywhere a block on its
/// own is: an item that is only a card wears no bullet beside it, and two or more such blocks in a row
/// are one task list (docs/mocks/task-link-card/board.png, B), drawn once from the translation like
/// code and tables — the rows say the tasks as they are now, in no language of their own.
struct InterleavedReplyView: View {
    let pairs: [BilingualPairs.Pair]
    /// "Translated · Hide original", at the end of the last pair's original
    /// (docs/mocks/translation-bilingual-hover); on a line of its own when that pair has none.
    var tail: MarkdownTail? = nil

    /// Cards are drawn only where the app's card store is; elsewhere a reference stays its link.
    @Environment(AppModel.self) private var app: AppModel?
    /// The tasks this conversation's create rows already draw: a lone link to one stays a link.
    @Environment(\.createdLinkKeys) private var createdLinkKeys

    var body: some View {
        let runs = OrbitLinkPlacement.taskRuns(pairs) { pair -> OrbitLinkRef? in
            guard app?.linkCards != nil, pair.kind == .item || pair.kind == .paragraph else { return nil }
            return OrbitLinkPlacement.loneTaskReference(pair.text, shown: createdLinkKeys)
        }
        #if os(macOS)
        let groups = interleavedGroups(runs)
        let tailInLastProse: Bool = {
            guard tail != nil, case .prose(_, _, _, let endsWithOriginal)? = groups.last else { return false }
            return endsWithOriginal
        }()
        let tailInLastPair: Bool = {
            guard tail != nil, case .pair(let pair, _)? = groups.last else { return false }
            return pair.original != nil
        }()
        VStack(alignment: .leading, spacing: Self.pairSpacing) {
            ForEach(Array(groups.enumerated()), id: \.offset) { i, group in
                switch group {
                case .prose(let segments, let startsHeading, let endsHeading, _):
                    SelectableText(segments: segments, ink: .transcript, fillWidth: true,
                                   tail: tailInLastProse && i == groups.count - 1 ? tail : nil)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, startsHeading && i > 0 ? Self.headingExtraTop : 0)
                        .padding(.bottom, endsHeading && i < groups.count - 1 ? Self.headingBottomTighten : 0)
                case .tasks(let refs):
                    OrbitLinkTaskListView(refs: refs)
                        .task(id: refs.map(\.target.key)) { app?.linkCards?.note(refs) }
                case .pair(let pair, let isLast):
                    pairView(pair, last: isLast)
                        .padding(.leading, CGFloat(pair.depth) * Self.indentStep)
                        .padding(.top, pair.kind == .heading && i > 0 ? Self.headingExtraTop : 0)
                        .padding(.bottom, pair.kind == .heading && i < groups.count - 1 ? Self.headingBottomTighten : 0)
                }
            }
            if let tail, !tailInLastProse && !tailInLastPair {
                tail.text.frame(maxWidth: .infinity, alignment: .leading).tailTint(tail)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("translation.interleaved")
        #else
        VStack(alignment: .leading, spacing: Self.pairSpacing) {
            ForEach(Array(runs.enumerated()), id: \.offset) { i, run in
                switch run {
                case .tasks(let refs):
                    OrbitLinkTaskListView(refs: refs)
                        .task(id: refs.map(\.target.key)) { app?.linkCards?.note(refs) }
                case .item(let pair):
                    pairView(pair, last: i == runs.count - 1)
                        .padding(.leading, CGFloat(pair.depth) * Self.indentStep)
                        .padding(.top, pair.kind == .heading && i > 0 ? Self.headingExtraTop : 0)
                        .padding(.bottom, pair.kind == .heading && i < runs.count - 1 ? Self.headingBottomTighten : 0)
                }
            }
            // The reply ends in a task list, or in a pair with no original (code, a table).
            if let tail, !Self.endsInOriginal(runs) {
                tail.text.frame(maxWidth: .infinity, alignment: .leading).tailTint(tail)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("translation.interleaved")
        #endif
    }

    #if os(macOS)
    private enum InterleavedGroup {
        case prose(segments: [ProseSegment], startsHeading: Bool, endsHeading: Bool, endsWithOriginal: Bool)
        case tasks([OrbitLinkRef])
        case pair(BilingualPairs.Pair, isLast: Bool)
    }

    /// Coalesce consecutive flowable bilingual pairs into one `SelectableText` so macOS readers can
    /// drag-select straight across translated items, headings, paragraphs, quotes, and their English
    /// originals in one gesture, while task lists, cards, code blocks, tables, and images stay islands.
    private func interleavedGroups(_ runs: [OrbitTaskRun<BilingualPairs.Pair>]) -> [InterleavedGroup] {
        var groups: [InterleavedGroup] = []
        var pending: [ProseSegment] = []
        var pendingStartsHeading = false
        var pendingEndsHeading = false
        var pendingEndsWithOriginal = false

        func flush() {
            if !pending.isEmpty {
                groups.append(.prose(segments: pending, startsHeading: pendingStartsHeading,
                                     endsHeading: pendingEndsHeading, endsWithOriginal: pendingEndsWithOriginal))
                pending = []
                pendingStartsHeading = false
                pendingEndsHeading = false
                pendingEndsWithOriginal = false
            }
        }

        for (i, run) in runs.enumerated() {
            let isLast = i == runs.count - 1
            switch run {
            case .tasks(let refs):
                flush()
                groups.append(.tasks(refs))
            case .item(let pair):
                guard let pairSegments = flowableSegments(for: pair, priorEmpty: pending.isEmpty,
                                                          priorEndedHeading: pendingEndsHeading) else {
                    flush()
                    groups.append(.pair(pair, isLast: isLast))
                    continue
                }
                if pending.isEmpty { pendingStartsHeading = (pair.kind == .heading) }
                pending.append(contentsOf: pairSegments)
                pendingEndsHeading = (pair.kind == .heading)
                pendingEndsWithOriginal = (pair.original != nil)
            }
        }
        flush()
        return groups
    }

    private func flowableSegments(
        for pair: BilingualPairs.Pair,
        priorEmpty: Bool,
        priorEndedHeading: Bool
    ) -> [ProseSegment]? {
        guard pair.kind == .heading || pair.kind == .paragraph || pair.kind == .item || pair.kind == .quote else {
            return nil
        }
        if pair.kind == .item, app?.linkCards != nil, OrbitLinkPlacement.loneTaskReference(pair.text, shown: createdLinkKeys) != nil {
            return nil
        }
        let blocks = orbitRenderBlocks(pair.text, cards: app?.linkCards, shown: createdLinkKeys)
        guard !blocks.isEmpty else { return nil }

        let pairGap: CGFloat
        if priorEmpty {
            pairGap = 0
        } else if pair.kind == .heading {
            pairGap = Self.pairSpacing + Self.headingExtraTop
        } else if priorEndedHeading {
            pairGap = max(0, Self.pairSpacing + Self.headingBottomTighten)
        } else {
            pairGap = Self.pairSpacing
        }

        var out: [ProseSegment] = []
        let isItem = pair.kind == .item
        let isQuote = pair.kind == .quote
        let itemMarker = isItem ? (pair.number.map { "\($0)." } ?? "•") : nil

        for (bIdx, rendered) in blocks.enumerated() {
            guard case .markdown(let block) = rendered else { return nil }
            let segGap: CGFloat = bIdx == 0 ? pairGap : 9
            switch block {
            case .heading(let level, let text):
                out.append(ProseSegment(
                    text: text, role: .heading(level), ink: isQuote ? .secondary : nil,
                    markdown: true, codeBackground: true,
                    leadingMarker: bIdx == 0 ? itemMarker : nil,
                    indent: pair.depth, indentStep: Self.indentStep,
                    alignWithPreviousMarker: isItem && bIdx > 0,
                    isQuote: isQuote, spacingBefore: segGap
                ))
            case .paragraph(let text):
                out.append(ProseSegment(
                    text: text, role: .body, ink: isQuote ? .secondary : nil,
                    markdown: true, codeBackground: true,
                    leadingMarker: bIdx == 0 ? itemMarker : nil,
                    indent: pair.depth, indentStep: Self.indentStep,
                    alignWithPreviousMarker: isItem && bIdx > 0,
                    isQuote: isQuote, spacingBefore: segGap
                ))
            case .list(let items):
                for (j, item) in items.enumerated() {
                    let marker: String? = (bIdx == 0 && j == 0 && itemMarker != nil)
                        ? itemMarker
                        : (item.continuation ? nil : (item.ordered ? "\(item.number ?? 1)." : (item.checkbox == nil ? "•" : nil)))
                    let symbol: String? = item.checkbox.map { $0 ? "checkmark.square.fill" : "square" }
                    out.append(ProseSegment(
                        text: item.text, role: .body, ink: isQuote ? .secondary : nil,
                        markdown: true, codeBackground: true,
                        leadingMarker: marker, markerSymbol: symbol,
                        indent: pair.depth + item.indent, indentStep: Self.indentStep,
                        alignWithPreviousMarker: item.continuation,
                        isQuote: isQuote, spacingBefore: (bIdx == 0 && j == 0) ? pairGap : 9
                    ))
                }
            case .quote(let text):
                out.append(ProseSegment(
                    text: text, role: .body, ink: .secondary,
                    markdown: true, codeBackground: true,
                    indent: pair.depth, indentStep: Self.indentStep,
                    isQuote: true, spacingBefore: segGap
                ))
            case .code, .table, .rule, .image:
                return nil
            }
        }

        if let original = pair.original {
            out.append(ProseSegment(
                text: original,
                role: .bilingual,
                ink: .bilingual,
                markdown: true,
                codeBackground: true,
                indent: pair.depth,
                indentStep: Self.indentStep,
                alignWithPreviousMarker: isItem,
                isQuote: isQuote,
                spacingBefore: Self.withinPairSpacing
            ))
        }
        return out
    }
    #endif

    private static func endsInOriginal(_ runs: [OrbitTaskRun<BilingualPairs.Pair>]) -> Bool {
        if case .item(let pair)? = runs.last { return pair.original != nil }
        return false
    }

    #if os(macOS)
    /// Web's `paddingLeft: depth * 22px` per nested pair.
    private static let indentStep: CGFloat = 22
    /// Measured against the web's interleaved reply (`.chat-interleaved-pair + …` 8px,
    /// `.chat-bilingual-original` 2px, a heading pair 14px): the original's 12.5pt lines already carry
    /// `ProseLayout.bilingualLineSpacing`, so the web's own values land on its baselines here.
    private static let pairSpacing: CGFloat = 8
    private static let withinPairSpacing: CGFloat = 3
    private static let headingExtraTop: CGFloat = 4
    private static let headingBottomTighten: CGFloat = 0
    #else
    private static let indentStep: CGFloat = 16
    private static let pairSpacing: CGFloat = 14
    private static let withinPairSpacing: CGFloat = 5
    private static let headingExtraTop: CGFloat = 6
    private static let headingBottomTighten: CGFloat = -6
    #endif

    @ViewBuilder private func pairView(_ pair: BilingualPairs.Pair, last: Bool) -> some View {
        switch pair.kind {
        case .item where app?.linkCards != nil && OrbitLinkPlacement.loneTaskReference(pair.text, shown: createdLinkKeys) != nil:
            // An item that is only a task card: the card, with no bullet floating beside it.
            words(pair, last: last)
        case .item:
            // The marker drawn here, as MarkdownView draws a list's, so the original can sit under
            // the item's words rather than under its bullet.
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                #if os(macOS)
                Text(pair.number.map { "\($0)." } ?? "•").monospacedDigit()
                #else
                Text(pair.number.map { "\($0)." } ?? "•").monospacedDigit().foregroundStyle(Color.transcriptInk.opacity(0.72))
                #endif
                words(pair, last: last)
            }
        case .quote:
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.secondary.opacity(0.4)).frame(width: 3)
                words(pair, last: last)
            }
        default:
            words(pair, last: last)
        }
    }

    private func words(_ pair: BilingualPairs.Pair, last: Bool) -> some View {
        VStack(alignment: .leading, spacing: Self.withinPairSpacing) {
            MarkdownView(source: pair.text)
            if let original = pair.original {
                #if os(macOS)
                SelectableText(
                    segments: [ProseSegment(text: original, role: .bilingual, ink: .bilingual,
                                            markdown: true, codeBackground: true)],
                    ink: .bilingual,
                    tail: last ? tail : nil
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("translation.original")
                #else
                (Text(BilingualEnglishView.inline(original)) + (last ? tail?.text ?? Text("") : Text("")))
                    .font(.orbitLabel)
                    .lineSpacing(ProseLayout.bilingualLineSpacing)
                    .foregroundStyle(Color.bilingualOriginalInk)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                    .tailTint(last ? tail : nil)
                    .accessibilityIdentifier("translation.original")
                #endif
            }
        }
    }
}

/// "Show both languages" (docs/mocks/session-translation/02-bilingual.png): the English the agent
/// read or wrote, under a dashed divider, a size smaller and grey — the owner's message, and a reply
/// whose blocks do not pair (frame 4 of 03-interleaved.png). A reply's English over
/// `BilingualEnglish.collapseLines` lines starts as a two-line faded preview with "Show English · N
/// lines", which opens it in place (frame 3); per message and never kept.
struct BilingualEnglishView: View {
    let english: String
    /// The language the agent works in, which `english` is in ("Show <Language> · N lines").
    var agentLanguage: TranslationLanguage = .agentDefault
    var collapsible = false
    var alignment: HorizontalAlignment = .leading
    /// A reply's "Translated · Hide original", at the end of the English's last line
    /// (docs/mocks/translation-bilingual-hover); after "Show English · N lines" while that line is out
    /// of sight.
    var tail: MarkdownTail? = nil
    @State private var open = false

    var body: some View {
        let lines = BilingualEnglish.lineCount(english)
        let collapsed = collapsible && !open && lines > BilingualEnglish.collapseLines
        VStack(alignment: alignment, spacing: 6) {
            DashedDivider()
            #if os(macOS)
            if collapsed {
                let rendered = inlineMarkdownRendered(english, style: .bilingual)
                rendered.text
                    .proseChipped(active: rendered.hasChips)
                    .font(.orbitNote)
                    .lineSpacing(ProseLayout.bilingualLineSpacing)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .mask {
                        LinearGradient(colors: [.black, .black.opacity(0.15)], startPoint: .center, endPoint: .bottom)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("translation.english")
            } else {
                SelectableText(
                    segments: [ProseSegment(text: english, role: .bilingual, ink: .bilingual,
                                            markdown: true, codeBackground: true)],
                    ink: .bilingual,
                    fillWidth: false,
                    tail: tail
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("translation.english")
            }
            #else
            (Text(Self.inline(english)) + (collapsed ? Text("") : tail?.text ?? Text("")))
                .font(.orbitLabel)
                .lineSpacing(ProseLayout.bilingualLineSpacing)
                .foregroundStyle(Color.bilingualOriginalInk)
                .lineLimit(collapsed ? 2 : nil)
                .fixedSize(horizontal: false, vertical: true)
                .mask {
                    if collapsed {
                        LinearGradient(colors: [.black, .black.opacity(0.15)], startPoint: .center, endPoint: .bottom)
                    } else {
                        Rectangle()
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .tailTint(collapsed ? nil : tail)
                .accessibilityIdentifier("translation.english")
            #endif
            if collapsed {
                HStack(spacing: 0) {
                    Button { open = true } label: {
                        Text(TranslationCopy.showEnglishLabel(lines: lines, agentLanguage)).underline()
                    }
                    .buttonStyle(.plain)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .contentShape(Rectangle())
                    tail?.text.tailTint(tail)
                }
            }
        }
    }
}

extension BilingualEnglishView {
    /// The English's inline Markdown (code spans, emphasis, links) drawn as such, its line breaks kept;
    /// words that do not parse are drawn as written. Dead/file references stay muted prose rather than links.
    static func inline(_ english: String) -> AttributedString {
        guard var attributed = try? AttributedString(markdown: english,
                                                     options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else {
            return AttributedString(english)
        }
        let deadRanges = attributed.runs
            .filter { run in
                run.link.map { AttachmentLink.isFileReference($0) || ReferenceLink.isInert($0) || ExternalLink.isDead($0) } == true
            }
            .map(\.range)
        for range in deadRanges { attributed[range].link = nil }
        #if os(iOS)
        let strongRuns: [(range: Range<AttributedString.Index>, italic: Bool)] = attributed.runs.compactMap { run in
            guard let intent = run.inlinePresentationIntent,
                  intent.contains(.stronglyEmphasized),
                  !intent.contains(.code) else { return nil }
            return (run.range, intent.contains(.emphasized))
        }
        for item in strongRuns {
            attributed[item.range].inlinePresentationIntent?.remove(.stronglyEmphasized)
            attributed[item.range].swiftUI.font = item.italic ? Font.orbitBilingualStrong.italic() : .orbitBilingualStrong
        }
        let codeRanges = attributed.runs
            .filter { $0.inlinePresentationIntent?.contains(.code) == true }
            .map(\.range)
        for range in codeRanges {
            attributed[range].inlinePresentationIntent?.remove(.stronglyEmphasized)
            attributed[range].swiftUI.font = .orbitBilingualInlineCode
            attributed[range].backgroundColor = Color.secondary.opacity(0.07)
        }
        #endif
        return attributed
    }
}

/// A one-point dashed rule the width of its container.
private struct DashedDivider: View {
    var body: some View {
        Line()
            .stroke(Color.secondary.opacity(0.45), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            .frame(height: 1)
            .frame(maxWidth: .infinity)
    }

    private struct Line: Shape {
        func path(in rect: CGRect) -> Path {
            var p = Path()
            p.move(to: CGPoint(x: rect.minX, y: rect.midY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
            return p
        }
    }
}

/// The composer's tag (6A): "<Language> → <Agent language>". Drawn only while the account translates.
/// A quick tap focuses the input box so tapping the empty composer near the pill does not jump away
/// to Settings by accident; holding opens Settings › General, where Translation is.
struct ComposerTranslationTag: View {
    let language: TranslationLanguage
    let agentLanguage: TranslationLanguage
    /// Until when the server is skipping a failing translator (`SessionTranslation.temporarilyUnavailableUntil`,
    /// policy board frame 6): till then the tag reads "… · unavailable, messages will wait". The server
    /// does not announce the instant passing, so the tag redraws itself then.
    var unavailableUntil: Date? = nil
    let focus: () -> Void
    let open: () -> Void

    var body: some View {
        if let until = unavailableUntil {
            TimelineView(.explicit([until])) { context in
                tag(unavailable: context.date < until)
            }
        } else {
            tag(unavailable: false)
        }
    }

    private func tag(unavailable: Bool) -> some View {
        Text(language.tag(to: agentLanguage, unavailable: unavailable))
            .font(.orbitMeta)
            .foregroundStyle(unavailable ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.secondary))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(unavailable ? Color.orange.opacity(0.12) : Color.primary.opacity(0.06), in: Capsule())
            .contentShape(Capsule())
            .gesture(
                LongPressGesture(minimumDuration: 0.45)
                    .exclusively(before: TapGesture())
                    .onEnded { result in
                        switch result {
                        case .first:
                            PlatformHaptics.tap()
                            open()
                        case .second:
                            focus()
                        }
                    }
            )
            .help("\(TranslationCopy.title) — hold to open settings")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(language.tag(to: agentLanguage, unavailable: unavailable))
            .accessibilityHint("Hold to open Translation settings")
            .accessibilityAction(named: "Open Translation settings", open)
    }
}

/// An approval card refused because the owner's words could not be translated (1A): why, naming "your
/// answer" (policy board frame 5), then Retry and Send as written, each press sending the same decision again.
struct UntranslatedDecisionRow: View {
    let console: ConsoleModel
    let approval: PendingApproval

    var body: some View {
        if let held = console.untranslatedDecisions[approval.id] {
            TranslationFootView(parts: held.foot) { action in
                Task {
                    await console.decide(approval, behavior: held.behavior, answers: held.answers,
                                         remember: held.remember, sendAsWritten: action == .sendAsWritten)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

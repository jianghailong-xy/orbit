import SwiftUI
import OrbitKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

// Cross-platform partial-text selection for Markdown and Wiki prose.
//
// - iOS: SwiftUI's `.textSelection(.enabled)` is unreliable inside the `List` that backs the
//   transcript — the collection view's own recognizers swallow the long-press — so `SelectableText`
//   renders flowable prose in a read-only, self-sizing TextKit 1 `UITextView`.
// - macOS: SwiftUI's `.textSelection(.enabled)` creates an isolated selection domain per leaf `Text`,
//   trapping drag-selection inside a single paragraph or list item. `SelectableText` renders each
//   flowable prose run in a read-only, self-sizing TextKit 1 `NSTextView` backed by
//   `ProseChipLayoutManager`, drawing web-parity rounded code/reference/file chips and quote bars
//   under the selection highlight so a reader can drag-select across headings, paragraphs, nested
//   lists, quotes, and bilingual originals in one gesture.

/// In-session find highlight context propagated via SwiftUI environment so `SelectableText`
/// paints matching words without mutating Markdown source strings. Nil when find is closed.
struct SessionFindHighlightContext: Equatable, Hashable {
    let query: String
    let isCurrentRow: Bool
}

private struct SessionFindHighlightKey: EnvironmentKey {
    static let defaultValue: SessionFindHighlightContext? = nil
}

extension EnvironmentValues {
    var sessionFindHighlight: SessionFindHighlightContext? {
        get { self[SessionFindHighlightKey.self] }
        set { self[SessionFindHighlightKey.self] = newValue }
    }
}

/// The base type role for a selectable prose leaf — picks the concrete `UIFont` / `NSFont`. Mirrors
/// the `Font.orbit*` tokens.
enum ProseRole: Hashable {
    case body          // orbitProse       — assistant / user prose
    case aside         // orbitProseAside  — thinking, tool-card markdown
    case label         // orbitLabel       — compact 12pt criteria / notes
    case heading(Int)  // orbitHeading     — h1–h4 ramp
    case tableCell     // orbitTableCell
    case code          // orbitMono        — fenced code (no wrap)
    case bilingual     // orbitNote        — bilingual interleaved original (macOS)
}

/// The resolved text colour for a selectable leaf. A small enum rather than a raw `Color` so UIKit /
/// AppKit map to a *dynamic* colour (baking a converted `Color` would freeze light/dark).
enum ProseInk: Hashable {
    case transcript    // long-form reply ink (web --text-1)
    case secondary     // thinking, blockquotes
    case primary       // user bubble (system label)
    case bilingual     // bilingual original ink (web --text-3)
    case aside         // a reason beside what it explains (web --text-2)
}

/// One laid-out paragraph inside a `SelectableText`. A leaf view (a fenced code block, a standalone
/// quote) is a single segment; a run of Markdown prose is several — headings, paragraphs, list
/// items, quotes, and bilingual originals sharing ONE text view so a drag selects straight across
/// them.
struct ProseSegment: Hashable {
    var text: String
    var role: ProseRole = .body
    /// Optional per-segment ink override (e.g. a muted quote or bilingual original inside a run).
    var ink: ProseInk? = nil
    /// Parse `text` as inline Markdown (bold/italic/code/links/strikethrough). Off for fenced code,
    /// which is rendered verbatim.
    var markdown: Bool = false
    /// Tint/chip inline `code` runs, mirroring the web `.md code` chip. Off inside headings on iOS.
    var codeBackground: Bool = true
    /// A list marker (`•` / `1.`) laid with a hanging indent, so the marker copies with the item and
    /// its wrapped lines align under the text (web's `.md li`).
    var leadingMarker: String? = nil
    /// An SF Symbol drawn in place of `leadingMarker`: a GFM task item's checkbox, which web draws as
    /// a real (disabled) `<input type="checkbox">`. Takes precedence when both are set.
    var markerSymbol: String? = nil
    /// List nesting depth; each level adds `indentStep` points of head indent (web's nested lists).
    var indent: Int = 0
    /// Horizontal indent per nesting level (16pt in standard Markdown lists, 20pt in macOS bilingual).
    var indentStep: CGFloat = 16
    /// Aligns both the first line and wrapped lines with the previous list item's text column (used
    /// for 2nd+ continuation paragraphs in a loose list item and bilingual originals under an item).
    var alignWithPreviousMarker: Bool = false
    /// Draws a 3pt rounded vertical blockquote bar on the leading edge and indents the text beside it.
    var isQuote: Bool = false
    /// Gap above this paragraph — the inter-block separation baked into the paragraph style so one
    /// text view reproduces the block `VStack` gaps.
    var spacingBefore: CGFloat = 0
}

/// Room on each side of an icon link that touches a word (`LinkGap`), as kerning on the character the room follows:
/// no character is added, so Copy and the selection's offsets stay as they were.
private func addLinkGaps(_ spans: [NSRange], contentStart: Int, em: CGFloat, to result: NSMutableAttributedString) {
    let text = result.string as NSString
    func character(at index: Int) -> (range: NSRange, value: Character?) {
        let range = text.rangeOfComposedCharacterSequence(at: index)
        return (range, text.substring(with: range).first)
    }
    func addRoom(after range: NSRange) {
        let existing = (result.attribute(.kern, at: range.location, effectiveRange: nil) as? CGFloat) ?? 0
        result.addAttribute(.kern, value: existing + em * LinkGap.em, range: range)
        #if os(macOS)
        // A code chip that ends here is drawn to its last character's kerning; it stops short of this room.
        if let chip = result.attribute(.orbitProseChip, at: range.location, effectiveRange: nil) as? MacProseChipAttr {
            chip.trailingSkip += em * LinkGap.em
        }
        #endif
    }
    for span in spans where span.length > 0 {
        if span.location > contentStart {
            let before = character(at: span.location - 1)
            if LinkGap.isNeeded(beside: before.value) { addRoom(after: before.range) }
        }
        let end = NSMaxRange(span)
        if end < text.length, LinkGap.isNeeded(beside: character(at: end).value) {
            addRoom(after: character(at: end - 1).range)
        }
    }
}

extension NSAttributedString.Key {
    /// What Copy puts for a citation's mark (`CitationMark.attachment`), which is a picture in the text.
    static let orbitCitation = NSAttributedString.Key("io.orbitd.citation")
}

#if os(iOS)

/// A read-only, self-sizing `UITextView` that renders inline-Markdown (or plain) prose with native
/// partial selection + Copy. Look matches the `Font.orbit*` tokens and the web transcript: the same
/// Dynamic-Type-tracked sizes (`preferredFont(forTextStyle:)`), the same faint inline-code tint, and
/// list markers that hang so wrapped lines align under the text. One view holds one or more
/// `ProseSegment`s, so a selection can span a whole run of prose blocks — not just one.
struct SelectableText: UIViewRepresentable {
    let segments: [ProseSegment]
    var ink: ProseInk = .transcript

    /// Leaf: a single run of text — a fenced code block, or one standalone block.
    init(text: String, role: ProseRole = .body, ink: ProseInk = .transcript,
         markdown: Bool = false, codeBackground: Bool = true, leadingMarker: String? = nil) {
        self.segments = [ProseSegment(text: text, role: role, markdown: markdown,
                                      codeBackground: codeBackground, leadingMarker: leadingMarker)]
        self.ink = ink
    }

    /// Words drawn at the end of the last segment's last line (`MarkdownView.tail`): a translated
    /// reply's "Translated · Hide original". Its link goes to the SwiftUI `openURL` around this view.
    var tail: MarkdownTail? = nil

    /// Merged: several prose paragraphs sharing one selection domain (see `MarkdownView.proseGroups`).
    init(segments: [ProseSegment], ink: ProseInk = .transcript, fillWidth: Bool = true, tail: MarkdownTail? = nil) {
        self.segments = segments
        self.ink = ink
        self.tail = tail
    }

    // The view re-renders (and rebuilds its baked fonts) when the text size changes — the fonts are
    // snapshotted at build time, not auto-adjusted by the text view — and bakes them at this size, so a
    // `.dynamicTypeSize` set around it (the iPad's wiki chat card) reaches the prose too.
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private func preferredFont(_ style: UIFont.TextStyle) -> UIFont {
        UIFont.preferredFont(forTextStyle: style,
                             compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize)))
    }

    // Only a lone fenced-code leaf renders unwrapped (its natural width scrolls in a horizontal
    // ScrollView); prose always wraps to the proposed width.
    private var wraps: Bool { !segments.allSatisfy { $0.role == .code } }

    // The transcript's attachment store, used to fetch the bytes behind a tapped
    // `orbit-attachment:` link, and the app model a failed fetch reports through and a tapped task or
    // session reference routes through. Both optional so a `SelectableText` outside those
    // environments renders fine (its links just stay inert).
    @Environment(AttachmentImageStore.self) private var attachments: AttachmentImageStore?
    @Environment(AppModel.self) private var app: AppModel?
    /// The session this prose belongs to, when a console around it knows. What a link naming a file
    /// by its path needs: the artifact route fetches it from that session's runner.
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.openTextFilePreview) private var openFilePreview
    @Environment(\.sessionFindHighlight) private var findHighlight
    @Environment(\.citations) private var citations
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale

    /// Remembers what a text view was last built from, so `updateUIView` can no-op when nothing
    /// changed. That matters twice over: the transcript re-evaluates its rows on every stream publish
    /// (~5×/sec during a turn), and reassigning `attributedText` each time would both re-parse the
    /// Markdown (a known battery hotspot) and *clear the user's active selection* mid-read.
    /// The same coordinator answers link taps (see `Coordinator` below).
    func makeCoordinator() -> Coordinator { Coordinator() }

    private var renderKey: Int {
        var hasher = Hasher()
        hasher.combine(segments)
        hasher.combine(ink)
        hasher.combine(tail)
        hasher.combine(dynamicTypeSize)
        hasher.combine(findHighlight)
        hasher.combine(citations)
        hasher.combine(colorScheme)
        hasher.combine(displayScale)
        return hasher.finalize()
    }

    func makeUIView(context: Context) -> UITextView {
        // TextKit 1 (`ChipLayoutManager` + `NSTextContainer`), as the composer's `GrowingTextEditor`
        // opts into and for the same reason: its `sizeThatFits` lays the whole text out and gives
        // the same height every time it is asked. TextKit 2 lays out lazily and estimates the rest,
        // so a tall reply measured differently from one pass to the next — and inside the
        // transcript's self-sizing `List` that never settled: opening the session froze the main
        // thread until the watchdog killed the app. Using a custom `NSLayoutManager` also lets us
        // draw rounded, bordered inline code and file chips without breaking native selection.
        let storage = NSTextStorage()
        let layout = ChipLayoutManager()
        // SwiftUI's `Text` leaves the font's leading out of its line; with it, a table cell's words ride 1 pt above
        // the plain `Text` cells of their row.
        if segments.allSatisfy({ $0.role == .tableCell }) { layout.usesFontLeading = false }
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = wraps
        container.lineFragmentPadding = 0
        container.maximumNumberOfLines = 0
        container.lineBreakMode = wraps ? .byWordWrapping : .byClipping
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        let tv = SelectableTextView(frame: .zero, textContainer: container)
        tv.isEditable = false
        tv.isSelectable = true
        tv.isScrollEnabled = false            // self-sizes; the transcript List does the scrolling
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.adjustsFontForContentSizeCategory = false   // fonts are baked per build (see dynamicTypeSize)
        tv.dataDetectorTypes = []             // links come from the Markdown, not from detection
        tv.delegate = context.coordinator     // an `orbit-attachment:` link downloads instead of opening
        tv.setContentCompressionResistancePriority(.required, for: .vertical)
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        // Before the no-op guard: the store arrives from the environment and the coordinator outlives
        // any single render, so it must be refreshed even when the text itself hasn't changed.
        context.coordinator.attachments = attachments ?? app?.consoleRegistry?.attachments
        context.coordinator.app = app
        context.coordinator.segments = segments
        context.coordinator.opensOverConsole = context.environment.opensPagesOverConsole
        context.coordinator.opensOverPage = context.environment.opensTasksOverPage
        context.coordinator.sessionID = sessionPreview?.sessionID
        context.coordinator.openFilePreview = openFilePreview
        let openURL = context.environment.openURL
        context.coordinator.openTail = { openURL($0) }
        let key = renderKey
        guard context.coordinator.key != key else { return }   // nothing changed — keep any live selection
        context.coordinator.key = key
        // Links take the tint from their own runs (`append`), so the tail's can stay grey.
        tv.linkTextAttributes = [:]
        let built = NSMutableAttributedString(attributedString: build())
        Self.applyFindHighlight(to: built, context: findHighlight)
        tv.attributedText = built
    }

    private static func applyFindHighlight(to attr: NSMutableAttributedString, context: SessionFindHighlightContext?) {
        guard let context, !context.query.isEmpty, attr.length > 0 else { return }
        let ranges = SessionFindLogic.matchUTF16Ranges(in: attr.string, query: context.query)
        guard !ranges.isEmpty else { return }
        let allBg = UIColor(red: 250 / 255, green: 204 / 255, blue: 21 / 255, alpha: 0.42)
        let curBg = UIColor(red: 245 / 255, green: 166 / 255, blue: 35 / 255, alpha: 1)
        let curFg = UIColor(red: 31 / 255, green: 35 / 255, blue: 41 / 255, alpha: 1)
        for (idx, range) in ranges.enumerated() {
            guard NSMaxRange(range) <= attr.length else { continue }
            if context.isCurrentRow && idx == 0 {
                attr.addAttribute(.backgroundColor, value: curBg, range: range)
                attr.addAttribute(.foregroundColor, value: curFg, range: range)
            } else {
                attr.addAttribute(.backgroundColor, value: allBg, range: range)
            }
        }
    }

    // iOS 16+: report the fitted size for the proposed width so the List row is exactly the text's
    // height. Prose wraps to the proposed width; code measures its natural (unwrapped) width and its
    // caller (a horizontal ScrollView) scrolls the overflow.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let maxWidth: CGFloat
        if wraps, let w = proposal.width, w.isFinite {
            maxWidth = w
        } else {
            maxWidth = .greatestFiniteMagnitude
        }
        // Answer a repeat question from memory. Measuring the live view lays its whole text out at
        // this width, then `_restoreSize` puts the old container size back and lays it all out again;
        // the List repeats that for every visible row on each bounds change, so a tall reply kept the
        // main thread in TextKit until the watchdog killed the app (0x8BADF00D, build 18498). Only
        // text the view already shows is remembered (`coordinator.key` is what it was built from).
        let coordinator = context.coordinator
        let key = renderKey
        let current = coordinator.key == key
        if current, coordinator.measuredKey == key, let size = coordinator.measured[maxWidth] { return size }
        let fit = uiView.sizeThatFits(CGSize(width: maxWidth, height: .greatestFiniteMagnitude))
        let width = maxWidth.isFinite ? min(maxWidth, ceil(fit.width)) : ceil(fit.width)
        let size = CGSize(width: width, height: ceil(fit.height))
        if current {
            if coordinator.measuredKey != key {
                coordinator.measuredKey = key
                coordinator.measured = [:]
            }
            coordinator.measured[maxWidth] = size
        }
        return size
    }

    // MARK: - Attributed string

    private func build() -> NSAttributedString {
        let result = NSMutableAttributedString()
        var lastMarkerIndent: CGFloat = 0
        for (i, seg) in segments.enumerated() {
            append(seg, into: result, color: (seg.ink ?? ink).uiColor,
                   lastMarkerIndent: &lastMarkerIndent, trailingNewline: i < segments.count - 1)
        }
        if let tail { result.append(tailRun(tail, paragraphOf: result)) }
        return result
    }

    /// `MarkdownTail.text` in UIKit: "  Translated · " and its underlined action, `.caption2` like
    /// `Font.orbitMeta`; clear, and no link, until shown.
    private func tailRun(_ tail: MarkdownTail, paragraphOf text: NSAttributedString) -> NSAttributedString {
        var attributes: [NSAttributedString.Key: Any] = [
            .font: preferredFont(.caption2),
            .foregroundColor: tail.shown ? UIColor.secondaryLabel : UIColor.clear,
        ]
        if text.length > 0, let para = text.attribute(.paragraphStyle, at: text.length - 1, effectiveRange: nil) {
            attributes[.paragraphStyle] = para
        }
        let run = NSMutableAttributedString(string: "  \(tail.lead) · ", attributes: attributes)
        var action = attributes
        action[.underlineStyle] = NSUnderlineStyle.single.rawValue
        if tail.shown { action[.link] = tail.url }
        run.append(NSAttributedString(string: tail.action, attributes: action))
        if let extra = tail.extra {
            run.append(NSAttributedString(string: " · ", attributes: attributes))
            var second = attributes
            second[.underlineStyle] = NSUnderlineStyle.single.rawValue
            if tail.shown { second[.link] = extra.url }
            run.append(NSAttributedString(string: extra.action, attributes: second))
        }
        return run
    }

    /// Append one paragraph. `trailingNewline` opens the next segment (the break is styled here so it
    /// belongs to *this* paragraph); the next segment's own `spacingBefore` then adds the block gap.
    private func append(_ seg: ProseSegment, into result: NSMutableAttributedString,
                        color: UIColor, lastMarkerIndent: inout CGFloat, trailingNewline: Bool) {
        let base = baseFont(for: seg.role)
        let para = NSMutableParagraphStyle()
        switch seg.role {
        case .code:      para.lineSpacing = 2
        case .tableCell: para.lineSpacing = ProseLayout.tableLineSpacing
        default:         para.lineSpacing = ProseLayout.lineSpacing
        }
        para.paragraphSpacingBefore = seg.spacingBefore
        if seg.role == .code { para.lineBreakMode = .byClipping }

        // List nesting: every line hangs at `indent × indentStep`; a marker hangs further so wrapped
        // lines align under the item's text rather than under its bullet.
        let indentBase = CGFloat(seg.indent) * seg.indentStep
        if seg.alignWithPreviousMarker && lastMarkerIndent > indentBase {
            para.firstLineHeadIndent = lastMarkerIndent
            para.headIndent = lastMarkerIndent
        } else {
            para.firstLineHeadIndent = indentBase
            para.headIndent = indentBase
        }

        if let markerRun = markerRun(for: seg, font: base) {
            let markerWidth = ceil(markerRun.size().width)
            para.headIndent = indentBase + markerWidth
            lastMarkerIndent = indentBase + markerWidth
            para.tabStops = [NSTextTab(textAlignment: .left, location: indentBase + markerWidth, options: [:])]
            para.defaultTabInterval = markerWidth
            markerRun.addAttribute(.paragraphStyle, value: para,
                                   range: NSRange(location: 0, length: markerRun.length))
            result.append(markerRun)
        } else if !seg.alignWithPreviousMarker {
            lastMarkerIndent = indentBase
        }

        // A Markdown segment's bare URLs are already `.link` runs by here (see `inlineMarkdownAttributed`),
        // so a pasted link is tappable: a selectable, non-editable UITextView opens `.link` runs on tap
        // and each is tinted here, on its own run (`linkTextAttributes` is empty so a tail's stays grey).
        let source = seg.markdown ? inlineMarkdownAttributed(seg.text) : AttributedString(seg.text)
        let contentStart = result.length
        var chipSpans: [(range: NSRange, kind: InlineChipKind)] = []
        var iconLinkSpans: [NSRange] = []
        var previousLink: URL?
        for run in source.runs {
            // Soft breaks inside a paragraph become LINE SEPARATORs so they wrap without picking up
            // paragraph spacing — only the real block break (the styled `\n` below) gets the gap.
            // `SelectableTextView.copy` restores them to `\n` so pasted prose keeps normal newlines.
            let piece = String(source[run.range].characters).replacingOccurrences(of: "\n", with: "\u{2028}")
            let intent = run.inlinePresentationIntent
            let isStrong = intent?.contains(.stronglyEmphasized) == true
            let isItalic = intent?.contains(.emphasized) == true
            let isCode = intent?.contains(.code) == true
            let isFileRef = run.link.map { AttachmentLink.isFileReference($0) } == true

            if let citation = run.link.flatMap({ HelpAskLogic.citation(of: $0.absoluteString) }).flatMap({ citations[$0] }) {
                let mark = NSMutableAttributedString(attachment: CitationMark.attachment(
                    citation, capHeight: base.capHeight, dark: colorScheme == .dark, scale: displayScale))
                var attrs: [NSAttributedString.Key: Any] = [.font: base, .paragraphStyle: para, .orbitCitation: "[\(citation.n)]"]
                if let url = citation.url { attrs[.link] = url }
                mark.addAttributes(attrs, range: NSRange(location: 0, length: mark.length))
                result.append(mark)
                previousLink = run.link
                continue
            }

            var font = base
            if isCode && !isFileRef {
                font = monoFont(matching: base, scale: 0.88, weight: isStrong ? .medium : .regular)
            } else if isStrong && isItalic {
                font = base.withWeight(.semibold).withTraits(.traitItalic)
            } else if isStrong {
                font = base.withWeight(.semibold)
            } else if isItalic {
                font = base.withTraits(.traitItalic)
            }

            var attrs: [NSAttributedString.Key: Any] = [
                .font: font, .foregroundColor: color, .paragraphStyle: para,
            ]
            if isCode, seg.codeBackground, !isFileRef {
                attrs[.orbitInlineChip] = InlineChipKind.code.rawValue
            }
            if intent?.contains(.strikethrough) == true {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            let runStart = result.length
            var isIconLink = false
            if let link = run.link {
                if isFileRef {
                    isIconLink = true
                    // An inline source or attachment link reads like a task citation: a paperclip
                    // icon joined with a narrow no-break space (`U+202F`) and link-tinted text,
                    // with no pill or border. Unreachable paths stay muted secondary ink.
                    let servesAttachment = AttachmentLink.attachmentID(link) != nil
                    let servesArtifact: Bool
                    if let sessionID = sessionPreview?.sessionID,
                       AttachmentLink.runnerArtifactPath(link, sessionID: sessionID) != nil
                           || AttachmentLink.checkoutRelativeFilePath(link.absoluteString) != nil {
                        servesArtifact = true
                    } else {
                        servesArtifact = false
                    }
                    let tappable = servesAttachment || servesArtifact
                    let fileTint = tappable ? UIColor.tintColor : ProseInk.secondary.uiColor
                    attrs[.foregroundColor] = fileTint
                    attrs[.underlineStyle] = 0
                    if tappable {
                        attrs[.link] = link
                    }
                    if link != previousLink {
                        let clip = paperclip(
                            font: font,
                            para: para,
                            tint: fileTint,
                            link: tappable ? link : nil
                        )
                        result.append(clip)
                    }
                } else if ReferenceLink.isInert(link) || ExternalLink.isDead(link) {
                    // A project or task list this app has no screen for, or a link that may not
                    // leave the app: its words read as prose.
                } else if let refKind = ComposerReferenceKind.from(url: link) {
                    // An inline Orbit reference reads as the composer's chip does: its kind's icon,
                    // then the title in the link colour, with no pill (web `.md-reference` parity).
                    isIconLink = true
                    attrs[.link] = link
                    attrs[.foregroundColor] = UIColor.tintColor
                    attrs[.underlineStyle] = 0
                    if link != previousLink {
                        result.append(referenceIcon(
                            kind: refKind,
                            font: font,
                            para: para,
                            tint: UIColor.tintColor,
                            link: link
                        ))
                    }
                } else if seg.role == .tableCell, DriveLogic.linkedEntryID(link.absoluteString) != nil {
                    // In a table a drive link carries the paperclip an upload beside it does.
                    isIconLink = true
                    attrs[.link] = link
                    attrs[.foregroundColor] = UIColor.tintColor
                    attrs[.underlineStyle] = 0
                    if link != previousLink {
                        result.append(paperclip(font: font, para: para, tint: UIColor.tintColor, link: link))
                    }
                } else {
                    attrs[.link] = link
                    attrs[.foregroundColor] = UIColor.tintColor
                }
            }
            let continuesLink = run.link == previousLink
            previousLink = run.link
            result.append(NSAttributedString(string: piece, attributes: attrs))
            if isIconLink {
                if continuesLink, let last = iconLinkSpans.indices.last {
                    iconLinkSpans[last].length = result.length - iconLinkSpans[last].location
                } else {
                    iconLinkSpans.append(NSRange(location: runStart, length: result.length - runStart))
                }
            }
            if isCode, seg.codeBackground, !isFileRef, result.length > runStart {
                chipSpans.append((NSRange(location: runStart, length: result.length - runStart), .code))
            }
        }

        // Reserve horizontal padding + breathing room around each inline chip via kerning (no
        // extra characters inserted, so copy/paste and selection offsets stay untouched).
        if !chipSpans.isEmpty {
            let fullNS = result.string as NSString
            for span in chipSpans where span.range.length > 0 {
                let pad = span.kind.padding
                let space = pad + InlineChipKind.outerGap
                if span.range.location > contentStart {
                    let prevIndex = span.range.location - 1
                    let prevChar = fullNS.character(at: prevIndex)
                    if prevChar != 0x09 && prevChar != 0x0A && prevChar != 0x2028 {
                        let existing = (result.attribute(.kern, at: prevIndex, effectiveRange: nil) as? CGFloat) ?? 0
                        result.addAttribute(.kern, value: existing + space, range: NSRange(location: prevIndex, length: 1))
                    }
                } else if seg.leadingMarker == nil && seg.markerSymbol == nil {
                    // A chip starting a non-list paragraph indents the first line by `pad` so its
                    // left border lands flush at `x = indentBase` without clipping.
                    para.firstLineHeadIndent = indentBase + pad
                }
                let lastIndex = span.range.location + span.range.length - 1
                let existingLast = (result.attribute(.kern, at: lastIndex, effectiveRange: nil) as? CGFloat) ?? 0
                result.addAttribute(.kern, value: existingLast + space, range: NSRange(location: lastIndex, length: 1))
            }
        }

        addLinkGaps(iconLinkSpans, contentStart: contentStart, em: base.pointSize, to: result)

        if trailingNewline {
            result.append(NSAttributedString(string: "\n", attributes: [.font: base, .paragraphStyle: para]))
        }
    }

    /// A list item's marker plus the tab that opens its text: its text marker (`•` / `1.`), a GFM
    /// task item's checkbox as an SF Symbol (sized to the surrounding type and sitting on the
    /// baseline, like `paperclip`), or — for an ordered task item — the number and then the box.
    /// Nil when the paragraph isn't a list item.
    private func markerRun(for seg: ProseSegment, font: UIFont) -> NSMutableAttributedString? {
        guard seg.leadingMarker != nil || seg.markerSymbol != nil else { return nil }
        let markerColor = UIColor.transcriptInk.withAlphaComponent(0.72)
        let run = NSMutableAttributedString()
        if let marker = seg.leadingMarker {
            run.append(NSAttributedString(string: seg.markerSymbol == nil ? marker : marker + " ",
                                          attributes: [.foregroundColor: markerColor]))
        }
        if let symbol = seg.markerSymbol {
            let attachment = NSTextAttachment()
            if let glyph = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(font: font))?
                .withTintColor(markerColor, renderingMode: .alwaysOriginal) {
                attachment.image = glyph
                attachment.bounds = CGRect(x: 0, y: font.descender, width: glyph.size.width, height: glyph.size.height)
            }
            run.append(NSAttributedString(attachment: attachment))
        }
        run.append(NSAttributedString(string: "\t"))
        run.addAttributes([.font: font], range: NSRange(location: 0, length: run.length))
        return run
    }

    /// The paperclip that opens an inline file reference, sized to the surrounding type and
    /// sitting on the baseline (a symbol image otherwise lays out from its own origin and rides high).
    /// Joined with a narrow no-break space (`U+202F`) so the glyph never orphans across a line break.
    private func paperclip(font: UIFont, para: NSParagraphStyle,
                           tint: UIColor = ProseInk.secondary.uiColor,
                           link: URL? = nil) -> NSAttributedString {
        let attachment = NSTextAttachment()
        let symbolFont = UIFont.systemFont(ofSize: max(11, font.pointSize * 0.86), weight: .regular)
        if let glyph = UIImage(systemName: "paperclip", withConfiguration: UIImage.SymbolConfiguration(font: symbolFont))?
            .withTintColor(tint, renderingMode: .alwaysOriginal) {
            attachment.image = glyph
            let yOffset = (font.capHeight - glyph.size.height) / 2
            attachment.bounds = CGRect(x: 0, y: yOffset, width: glyph.size.width, height: glyph.size.height)
        }
        let clip = NSMutableAttributedString(attachment: attachment)
        clip.append(NSAttributedString(string: "\u{202F}"))   // narrow no-break space keeps clip glued to label
        var attrs: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: para]
        if let link { attrs[.link] = link }
        clip.addAttributes(attrs, range: NSRange(location: 0, length: clip.length))
        return clip
    }

    /// Leading SF Symbol for an inline Orbit reference (`orbit-session:`, `orbit-task:`, …),
    /// matching web's `.md-reference-icon`: sized to the surrounding type, tinted in the link
    /// colour, and followed by a thin space stripped with U+FFFC on Copy.
    private func referenceIcon(kind: ComposerReferenceKind, font: UIFont, para: NSParagraphStyle,
                               tint: UIColor, link: URL) -> NSAttributedString {
        let attachment = NSTextAttachment()
        let symbolFont = UIFont.systemFont(ofSize: max(11, round(font.pointSize * 0.86)), weight: .regular)
        if let glyph = UIImage(systemName: kind.symbolName, withConfiguration: UIImage.SymbolConfiguration(font: symbolFont))?
            .withTintColor(tint, renderingMode: .alwaysOriginal) {
            attachment.image = glyph
            let yOffset = (font.capHeight - glyph.size.height) / 2
            attachment.bounds = CGRect(x: 0, y: yOffset, width: glyph.size.width, height: glyph.size.height)
        }
        let icon = NSMutableAttributedString(attachment: attachment)
        icon.append(NSAttributedString(string: "\u{2009}"))
        icon.addAttributes([
            .font: font,
            .paragraphStyle: para,
            .link: link,
            .foregroundColor: tint,
            .underlineStyle: 0,
        ], range: NSRange(location: 0, length: icon.length))
        return icon
    }

    private func baseFont(for role: ProseRole) -> UIFont {
        switch role {
        case .body:      return preferredFont(.callout)
        case .aside:     return preferredFont(.subheadline)
        case .label, .bilingual: return preferredFont(.footnote)
        case .tableCell: return preferredFont(.subheadline)
        case .code:      return monoFont(matching: preferredFont(.footnote), scale: 1.0)
        case .heading(let level):
            // Mirror `Font.orbitHeading(_:)`: 22 / 20 / 17 semibold over 16pt .callout prose.
            let style: UIFont.TextStyle = level == 1 ? .title2 : (level == 2 ? .title3 : .headline)
            return preferredFont(style).withWeight(.semibold)
        }
    }

    private func monoFont(matching f: UIFont, scale: CGFloat = 0.88, weight: UIFont.Weight = .regular) -> UIFont {
        let scaled = round(f.pointSize * scale * 2) / 2
        return UIFont.monospacedSystemFont(ofSize: scaled, weight: weight)
    }
}

extension SelectableText {
    /// Holds the render key `updateUIView` compares against, and answers link taps: an
    /// `orbit-attachment:<id>` link isn't a URL anything can open (the bytes are bearer-guarded), so
    /// tapping one downloads the file and offers it through the share sheet — iOS's "download": Save
    /// to Files, Save Image, AirDrop. A file named by a path in the session's own directories goes
    /// the same way, through the artifact route (`downloadArtifact`). A task or session reference
    /// (`orbit-task:<id>`) opens it in the app. Every other link keeps the system's default action.
    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var key: Int?
        /// Fitted sizes by proposed width for the text built from `measuredKey` (see `sizeThatFits`).
        var measuredKey: Int?
        var measured: [CGFloat: CGSize] = [:]
        var attachments: AttachmentImageStore?
        var app: AppModel?
        /// What the text was built from: a link's title, its file's name, is only there.
        var segments: [ProseSegment] = []
        /// A phone's conversation: what a link in it opens is pushed over it (`opensPagesOverConsole`).
        var opensOverConsole = false
        /// A wide shell's page: a task a link names opens over it (`opensTasksOverPage`).
        var opensOverPage = false
        /// The session whose runner answers for a file named by path; nil outside a console, where
        /// such a link is drawn as prose and never reaches this handler.
        var sessionID: String?
        /// Answers the tail's link (`SelectableText.tail`) through the SwiftUI `openURL` around the view.
        var openTail: ((URL) -> Void)?
        var openFilePreview: EquatableAction<TextFilePreviewTarget>?
        private var downloading: Set<String> = []
        /// UIKit's own menus and toasts, outside the SwiftUI environment.
        private var l10n: OrbitL10n { app?.l10n ?? OrbitL10n(.en) }

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                      defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content else { return defaultAction }
            if url.scheme == MarkdownTail.scheme {
                return UIAction(title: l10n.t(OrbitL10n.Sessions.transcriptOpen)) { [weak self] _ in self?.openTail?(url) }
            }
            if let place = SettingsFromConversation.place(for: url) {
                return UIAction(title: "Open") { [weak self] _ in
                    self?.app?.openSettings(at: place)
                }
            }
            if let route = ReferenceLink.route(url) {
                return UIAction(title: l10n.t(OrbitL10n.Sessions.transcriptOpen)) { [weak self] _ in
                    guard let self else { return }
                    self.app?.openFromConversation(route, overConsole: self.opensOverConsole,
                                                   overPage: self.opensOverPage)
                }
            }
            // Everything else this app can open — a project reference, whose page is not a `Route`,
            // a page URL of this deployment written as a markdown link, an `/enroll?code=…` link, which
            // raises the approve sheet, and a team's invitation or page — goes through the app's own
            // link door, the same one a card's tap uses. Left to the system, a link to this deployment
            // opens Safari: iOS never hands an app its own universal link back.
            if app?.orbitRef(for: url) != nil || app?.enrollLinkCode(in: url) != nil || app?.isTeamLink(url) == true {
                return UIAction(title: l10n.t(OrbitL10n.Sessions.transcriptOpen)) { [weak self] _ in
                    guard let self else { return }
                    _ = self.app?.openOrbitLink(url, overConsole: self.opensOverConsole,
                                                overPage: self.opensOverPage)
                }
            }
            if DriveLogic.linkedEntryID(url.absoluteString) != nil {
                return UIAction(title: "Open") { [weak self] _ in
                    guard let self else { return }
                    _ = self.app?.openDriveLink(url, overConsole: self.opensOverConsole)
                }
            }
            if let id = AttachmentLink.attachmentID(url) {
                let label = Self.linkLabel(in: textView, range: textItem.range)
                return UIAction(title: l10n.t(OrbitL10n.Sessions.transcriptDownload)) { [weak self] _ in
                    self?.download(id, label: label)
                }
            }
            if let sessionID,
               let path = AttachmentLink.runnerArtifactPath(url, sessionID: sessionID)
                   ?? AttachmentLink.checkoutRelativeFilePath(url.absoluteString) {
                return UIAction(title: l10n.t(OrbitL10n.Sessions.transcriptDownload)) { [weak self] _ in
                    self?.downloadArtifact(path)
                }
            }
            return ExternalLink.mayLeaveTheApp(url) ? defaultAction : nil
        }

        private static func linkLabel(in textView: UITextView, range: NSRange) -> String? {
            guard range.location != NSNotFound,
                  range.location + range.length <= textView.attributedText.length else { return nil }
            let raw = textView.attributedText.attributedSubstring(from: range).string
                .replacingOccurrences(of: "\u{FFFC}\u{202F}", with: "")
                .replacingOccurrences(of: "\u{FFFC}\u{2009}", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return raw.isEmpty ? nil : raw
        }

        /// A file the session's runner is holding, by path: the control plane asks it to upload the
        /// bytes, and previewable text/Markdown/HTML files open in-app while everything else falls
        /// back to the share sheet.
        private func downloadArtifact(_ path: String) {
            guard let attachments, let sessionID, !downloading.contains(path) else { return }
            downloading.insert(path)
            Task { [weak self] in
                defer { self?.downloading.remove(path) }
                guard let data = await attachments.artifactData(sessionID: sessionID, path: path),
                      !data.isEmpty else {
                    if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptDownloadFailed), tone: .error) }
                    return
                }
                let fileName = AttachmentLink.fileName(inPath: path)
                if let preview = TextFilePreview(data: data, fileName: fileName),
                   let openFilePreview = self?.openFilePreview {
                    openFilePreview(TextFilePreviewTarget(preview: preview, data: data, title: fileName))
                } else {
                    FileHandoff.deliver(data, named: fileName)
                }
            }
        }

        private func download(_ id: String, label: String?) {
            guard let attachments, !downloading.contains(id) else { return }
            downloading.insert(id)
            let name = MarkdownFileRef.attachmentTitle(id, in: segments.map(\.text)) ?? label ?? "file"
            Task { [weak self] in
                defer { self?.downloading.remove(id) }
                // Say so rather than leaving the tap looking dead — the very complaint this handler
                // exists to answer (offline, or an attachment the server no longer holds).
                guard let file = await attachments.resolveAttachmentFile(
                    id, name: name, mime: nil, probe: !FilePreviewLogic.hasFileExtension(name)
                ), !file.data.isEmpty else {
                    if let expired = attachments.expiry(id) {
                        if let app = self?.app { app.showToast(app.l10n.expiredLine(expired.expiredAt), tone: .neutral) }
                    } else {
                        if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptDownloadFailed), tone: .error) }
                    }
                    return
                }
                let fileName = AttachmentLink.fileName(file.name, sniffing: file.data)
                if let preview = TextFilePreview(data: file.data, fileName: fileName, mime: file.mime),
                   let openFilePreview = self?.openFilePreview {
                    openFilePreview(TextFilePreviewTarget(preview: preview, data: file.data, title: fileName))
                } else if !FileHandoff.deliver(file.data, named: fileName) {
                    if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptDownloadFailed), tone: .error) }
                }
            }
        }
    }
}

/// A read-only `UITextView` that cleans up the layout sentinels on Copy, so copied prose pastes as
/// the reader sees it: the soft break (U+2028, used inside a merged prose run so wrapped lines don't
/// pick up inter-block spacing) becomes an ordinary `\n`, and the symbol glyphs — the paperclip on an
/// unreachable file link, a task item's checkbox — drop out with their spacers (a text attachment
/// pastes as U+FFFC otherwise). A browser copies a task list the same way: the `<input>` leaves nothing.
final class SelectableTextView: UITextView {
    override func copy(_ sender: Any?) {
        super.copy(sender)
        guard var copied = UIPasteboard.general.string else { return }
        let selected = NSMutableAttributedString(attributedString: attributedText.attributedSubstring(from: selectedRange))
        var cites = false
        selected.enumerateAttribute(.orbitCitation, in: NSRange(location: 0, length: selected.length), options: .reverse) { words, range, _ in
            guard let words = words as? String else { return }
            selected.replaceCharacters(in: range, with: words)
            cites = true
        }
        if cites { copied = selected.string }
        let clean = copied
            .replacingOccurrences(of: "\u{2028}", with: "\n")
            .replacingOccurrences(of: "\u{FFFC}\u{202F}", with: "")
            .replacingOccurrences(of: "\u{FFFC}\u{2009}", with: "")
            .replacingOccurrences(of: "\u{FFFC}\t", with: "")
        if cites || clean != copied { UIPasteboard.general.string = clean }
    }

    /// UIKit gives each link an element that says the link's characters. A citation's is a picture, so it gets its label.
    override var accessibilityElements: [Any]? {
        get {
            let paragraphs = super.accessibilityElements
            var labels: [String] = []
            textStorage.enumerateAttribute(.orbitCitation, in: NSRange(location: 0, length: textStorage.length)) { words, range, _ in
                let attrs = textStorage.attributes(at: range.location, effectiveRange: nil)
                guard words != nil, attrs[.link] != nil, let mark = attrs[.attachment] as? NSTextAttachment else { return }
                labels.append(mark.accessibilityLabel ?? "")
            }
            guard !labels.isEmpty else { return paragraphs }
            let marks = (paragraphs ?? []).flatMap { ($0 as? NSObject)?.accessibilityElements ?? [] }
                .compactMap { $0 as? NSObject }.filter { $0.accessibilityLabel == "\u{FFFC}" }
            for (mark, label) in zip(marks, labels) { mark.accessibilityLabel = label }
            return paragraphs
        }
        set { super.accessibilityElements = newValue }
    }
}

private extension ProseInk {
    var uiColor: UIColor {
        switch self {
        case .transcript: return .transcriptInk
        case .secondary, .bilingual, .aside: return .secondaryLabel
        case .primary:    return .label
        }
    }
}

private extension NSAttributedString.Key {
    static let orbitInlineChip = NSAttributedString.Key("orbitInlineChip")
}

private enum InlineChipKind: Int {
    case code = 1

    static let outerGap: CGFloat = 1.5

    var padding: CGFloat {
        switch self {
        case .code: return 4.5
        }
    }

    var cornerRadius: CGFloat {
        switch self {
        case .code: return 4
        }
    }

    var fillColor: UIColor {
        switch self {
        case .code: return .orbitCodeChipFill
        }
    }

    var borderColor: UIColor {
        switch self {
        case .code: return .orbitCodeChipBorder
        }
    }
}

/// TextKit 1 layout manager that paints subtle rounded, bordered chips behind inline `code` and
/// inline file references (`ProseChips` parity on iOS) while keeping native `UITextView` selection
/// and copy untouched. Vertically anchored to each run's exact baseline + font metrics so
/// `ProseLayout.lineSpacing` never stretches chips into the inter-line gap.
private final class ChipLayoutManager: NSLayoutManager {
    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage, let ctx = UIGraphicsGetCurrentContext() else { return }
        let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        storage.enumerateAttribute(.orbitInlineChip, in: charRange, options: []) { value, range, _ in
            guard let raw = value as? Int, let kind = InlineChipKind(rawValue: raw) else { return }
            let gRange = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            guard gRange.length > 0,
                  let container = textContainer(forGlyphAt: gRange.location, effectiveRange: nil) else { return }
            let font = (storage.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont)
                ?? UIFont.preferredFont(forTextStyle: .callout)
            var slices: [(firstGlyph: Int, rect: CGRect, lineOrigin: CGPoint)] = []
            var idx = gRange.location
            let end = NSMaxRange(gRange)
            while idx < end {
                var lineRange = NSRange(location: 0, length: 0)
                let lineFrag = lineFragmentRect(forGlyphAt: idx, effectiveRange: &lineRange)
                let sliceStart = max(idx, lineRange.location)
                let sliceEnd = min(end, NSMaxRange(lineRange))
                if sliceEnd > sliceStart {
                    let sliceRange = NSRange(location: sliceStart, length: sliceEnd - sliceStart)
                    let box = boundingRect(forGlyphRange: sliceRange, in: container)
                    // Clamp to the actual first glyph's x so wrapped continuation lines in a
                    // hanging-indented list never stretch the chip back into the bullet/number gutter.
                    let glyphStartX = lineFrag.origin.x + location(forGlyphAt: sliceStart).x
                    let tightMinX = max(box.minX, glyphStartX)
                    let tightWidth = box.maxX - tightMinX
                    if tightWidth > 0 {
                        let tightBox = CGRect(x: tightMinX, y: box.minY, width: tightWidth, height: box.height)
                        slices.append((sliceStart, tightBox, lineFrag.origin))
                    }
                }
                let next = NSMaxRange(lineRange)
                if next <= idx { break }
                idx = next
            }
            guard !slices.isEmpty else { return }
            ctx.saveGState()
            let strokeWidth: CGFloat = 0.75
            kind.fillColor.setFill()
            kind.borderColor.setStroke()
            for (index, slice) in slices.enumerated() {
                let rect = slice.rect
                let baseline = slice.lineOrigin.y + location(forGlyphAt: slice.firstGlyph).y
                let chipTop = baseline - font.ascender - 1.5
                let chipHeight = max(14, (font.ascender - font.descender) + 3.0)
                let leftPad = min(kind.padding, max(0, rect.minX))
                let isLastLine = index == slices.count - 1
                let rightAdjust = isLastLine ? -InlineChipKind.outerGap : 2.0
                let chipRect = CGRect(
                    x: origin.x + rect.minX - leftPad,
                    y: origin.y + chipTop,
                    width: max(8, rect.width + leftPad + rightAdjust),
                    height: chipHeight
                ).insetBy(dx: strokeWidth / 2, dy: strokeWidth / 2)
                let path = UIBezierPath(roundedRect: chipRect, cornerRadius: kind.cornerRadius)
                path.lineWidth = strokeWidth
                path.fill()
                path.stroke()
            }
            ctx.restoreGState()
        }
    }
}

private extension UIColor {
    /// The dynamic UIKit twin of `Color.transcriptInk` (web `--text-1`: #1F2329 light / #C9CED5 dark),
    /// so a selected reply keeps the right ink in both appearances.
    static let transcriptInk = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0xC9 / 255, green: 0xCE / 255, blue: 0xD5 / 255, alpha: 1)
            : UIColor(red: 0x1F / 255, green: 0x23 / 255, blue: 0x29 / 255, alpha: 1)
    }

    static let orbitCodeChipFill = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor.white.withAlphaComponent(0.07)
            : UIColor(red: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255, alpha: 1)
    }

    static let orbitCodeChipBorder = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x34 / 255, green: 0x34 / 255, blue: 0x38 / 255, alpha: 1)
            : UIColor(red: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255, alpha: 1)
    }
}

private extension UIFont {
    func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        let merged = fontDescriptor.symbolicTraits.union(traits)
        guard let descriptor = fontDescriptor.withSymbolicTraits(merged) else { return self }
        return UIFont(descriptor: descriptor, size: 0)   // 0 keeps the descriptor's point size
    }

    func withWeight(_ weight: UIFont.Weight) -> UIFont {
        UIFont.systemFont(ofSize: pointSize, weight: weight)
    }
}
#elseif os(macOS)

// MARK: - macOS TextKit 1 SelectableText & MacAttributedSelectableText

extension NSAttributedString.Key {
    /// Marks a chip run (`MacProseChipAttr`) drawn by `ProseChipLayoutManager`.
    static let orbitProseChip = NSAttributedString.Key("io.orbitd.proseChip")
    /// Marks an invisible leading spacer attachment inserted before a chip at line/paragraph start.
    static let orbitChipSpacer = NSAttributedString.Key("io.orbitd.chipSpacer")
    /// Marks the `\t` tab following a list marker (`1.` / `•` / checkbox) so Copy converts it to `" "`
    /// (or strips it after a checkbox) while leaving literal user tabs untouched.
    static let orbitMarkerTab = NSAttributedString.Key("io.orbitd.markerTab")
    /// Marks a paperclip or checkbox symbol attachment (and its following thin space) to drop on Copy.
    static let orbitDropOnCopy = NSAttributedString.Key("io.orbitd.dropOnCopy")
    /// Marks the trailing `MarkdownTail` ("  Translated · Show original") so Copy never includes it.
    static let orbitMarkdownTail = NSAttributedString.Key("io.orbitd.markdownTail")
    /// Marks a blockquote paragraph (`CGFloat` bar X offset) so `ProseChipLayoutManager` draws its 3pt rail.
    static let orbitQuoteBar = NSAttributedString.Key("io.orbitd.quoteBar")
    /// Marks a Wiki article section heading paragraph so `ProseChipLayoutManager` draws its 1pt hairline.
    static let orbitSectionDivider = NSAttributedString.Key("io.orbitd.sectionDivider")
}

/// Payload carried on `.orbitProseChip` runs so `ProseChipLayoutManager` can draw rounded code,
/// Orbit reference, and inline file pills underneath AppKit's selection highlight.
final class MacProseChipAttr: NSObject {
    let id: Int
    let kind: ProseChipKind
    let font: NSFont
    let muted: Bool
    /// Extra kerning added to the last character of this chip because another chip immediately follows
    /// it without intervening characters; subtracted from the chip's right edge so adjacent chips never collide.
    var trailingSkip: CGFloat

    init(id: Int, kind: ProseChipKind, font: NSFont, muted: Bool, trailingSkip: CGFloat = 0) {
        self.id = id
        self.kind = kind
        self.font = font
        self.muted = muted
        self.trailingSkip = trailingSkip
    }
}

/// Coordinates read-only prose selection across mounted `MacSelectableTextView` instances sharing
/// the same outermost vertical scroll container (e.g. a transcript `List` or Wiki `ScrollView`),
/// so drag-selecting crosses multiple messages, fenced code blocks, and Wiki sections seamlessly
/// while keeping independent panes (such as a file preview panel) isolated.
@MainActor final class ProseSelectionCoordinator {
    static let shared = ProseSelectionCoordinator()
    static let horizontalScrollIdentifier = NSUserInterfaceItemIdentifier("io.orbitd.horizontalScrollView")

    private struct WeakView {
        weak var view: MacSelectableTextView?
    }

    private var registered: [WeakView] = []
    private weak var owner: MacSelectableTextView?
    private weak var activeContainer: NSView?
    private var anchorPointInContainer: NSPoint?
    private var participating: [WeakView] = []
    private(set) var isTransitioningFirstResponder = false
    private var keyWindowObservers: [NSObjectProtocol] = []

    private init() {
        let nc = NotificationCenter.default
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            let token = nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.redrawParticipating()
                }
            }
            keyWindowObservers.append(token)
        }
    }

    func register(_ view: MacSelectableTextView) {
        registered.removeAll { $0.view == nil }
        if !registered.contains(where: { $0.view === view }) {
            registered.append(WeakView(view: view))
        }
    }

    func unregister(_ view: MacSelectableTextView) {
        registered.removeAll { $0.view == nil || $0.view === view }
        participating.removeAll { $0.view == nil || $0.view === view }
        view.isInActiveSelection = false
        if owner === view {
            owner = nil
            if participating.isEmpty {
                activeContainer = nil
                anchorPointInContainer = nil
            }
        }
    }

    /// Outermost vertical `NSScrollView` enclosing `view`, walking past inner horizontal scrollers
    /// (`HorizontalScrollView` on code blocks and tables) so code islands share the transcript or
    /// Wiki selection scope while separate split panes stay isolated.
    static func outerVerticalScrollView(for view: NSView) -> NSScrollView? {
        var outer: NSScrollView?
        var cursor = view.enclosingScrollView
        while let sv = cursor {
            if sv.identifier != horizontalScrollIdentifier {
                outer = sv
            }
            cursor = sv.superview?.enclosingScrollView
        }
        return outer
    }

    static func selectionContainer(for view: NSView) -> NSView? {
        if let doc = outerVerticalScrollView(for: view)?.documentView {
            return doc
        }
        return view.window?.contentView
    }

    /// Visual top-to-bottom Y coordinate in `container` (always ascending downward regardless of
    /// whether `container.isFlipped` is true or false).
    static func visualY(of pointInContainer: NSPoint, in container: NSView) -> CGFloat {
        container.isFlipped ? pointInContainer.y : (container.bounds.height - pointInContainer.y)
    }

    static func visualRect(of view: NSView, in container: NSView) -> CGRect {
        let rect = view.convert(view.bounds, to: container)
        if container.isFlipped { return rect }
        return CGRect(
            x: rect.minX,
            y: container.bounds.height - rect.maxY,
            width: rect.width,
            height: rect.height
        )
    }

    func whileTransitioningFirstResponder(_ body: () -> Void) {
        let prior = isTransitioningFirstResponder
        isTransitioningFirstResponder = true
        defer { isTransitioningFirstResponder = prior }
        body()
    }

    /// Activate single-view ownership on `view`, clearing stale selections in any other prose views.
    func activate(_ view: MacSelectableTextView) {
        clearAll(except: view)
        owner = view
        activeContainer = Self.selectionContainer(for: view)
        anchorPointInContainer = nil
        setParticipating([view])
    }

    func clearAll(except kept: MacSelectableTextView? = nil) {
        let prior = participating.compactMap(\.view)
        for v in prior where v !== kept {
            v.isInActiveSelection = false
            if v.selectedRange().length > 0 {
                v.setSelectedRange(NSRange(location: 0, length: 0))
            }
        }
        if let prevOwner = owner, prevOwner !== kept {
            prevOwner.isInActiveSelection = false
            if prevOwner.selectedRange().length > 0 {
                prevOwner.setSelectedRange(NSRange(location: 0, length: 0))
            }
        }
        if let kept {
            participating = [WeakView(view: kept)]
            kept.isInActiveSelection = true
        } else {
            owner = nil
            activeContainer = nil
            anchorPointInContainer = nil
            participating = []
        }
    }

    func clearSelection(ifOwnedBy view: MacSelectableTextView) {
        guard !isTransitioningFirstResponder else { return }
        if owner === view {
            clearAll(except: nil)
        } else if view.selectedRange().length > 0 {
            view.isInActiveSelection = false
            view.setSelectedRange(NSRange(location: 0, length: 0))
        }
    }

    func canExtendSelection(in container: NSView) -> Bool {
        activeContainer === container && anchorPointInContainer != nil
    }

    func beginDragSelection(anchorPoint: NSPoint, in container: NSView, owner: MacSelectableTextView) {
        clearAll(except: nil)
        register(owner)
        self.owner = owner
        self.activeContainer = container
        self.anchorPointInContainer = anchorPoint
        let idx = owner.clampedCharIndex(forContainerPoint: anchorPoint, in: container)
        owner.setSelectedRange(NSRange(location: idx, length: 0))
        setParticipating([owner])
    }

    func updateDragSelection(to currentPoint: NSPoint, in container: NSView, owner: MacSelectableTextView) {
        register(owner)
        let anchor = (activeContainer === container ? anchorPointInContainer : nil) ?? currentPoint
        self.owner = owner
        self.activeContainer = container
        self.anchorPointInContainer = anchor

        let anchorVY = Self.visualY(of: anchor, in: container)
        let currentVY = Self.visualY(of: currentPoint, in: container)
        let topPoint: NSPoint
        let bottomPoint: NSPoint
        let topVY: CGFloat
        let bottomVY: CGFloat
        if anchorVY < currentVY || (abs(anchorVY - currentVY) < 0.5 && anchor.x <= currentPoint.x) {
            topPoint = anchor
            bottomPoint = currentPoint
            topVY = anchorVY
            bottomVY = currentVY
        } else {
            topPoint = currentPoint
            bottomPoint = anchor
            topVY = currentVY
            bottomVY = anchorVY
        }

        let views = candidateViews(in: container)
        var selectedViews: [MacSelectableTextView] = []

        for view in views {
            let rect = Self.visualRect(of: view, in: container)
            let len = view.selectableLength
            let range: NSRange

            let topInside = topVY >= rect.minY && topVY <= rect.maxY
            let bottomInside = bottomVY >= rect.minY && bottomVY <= rect.maxY

            if bottomVY < rect.minY || topVY > rect.maxY {
                range = NSRange(location: 0, length: 0)
            } else if topInside && bottomInside {
                let i1 = view.clampedCharIndex(forContainerPoint: anchor, in: container)
                let i2 = view.clampedCharIndex(forContainerPoint: currentPoint, in: container)
                range = NSRange(location: min(i1, i2), length: abs(i2 - i1))
            } else if topVY < rect.minY && bottomVY > rect.maxY {
                range = NSRange(location: 0, length: len)
            } else if topInside {
                let start = view.clampedCharIndex(forContainerPoint: topPoint, in: container)
                range = NSRange(location: start, length: max(0, len - start))
            } else {
                let end = view.clampedCharIndex(forContainerPoint: bottomPoint, in: container)
                range = NSRange(location: 0, length: end)
            }

            if view.selectedRange() != range {
                view.setSelectedRange(range)
            }
            if range.length > 0 {
                selectedViews.append(view)
            }
        }

        let selectedIDs = Set(selectedViews.map(ObjectIdentifier.init))
        for prev in participating.compactMap(\.view) where !selectedIDs.contains(ObjectIdentifier(prev)) {
            prev.isInActiveSelection = false
            if prev.selectedRange().length > 0 {
                prev.setSelectedRange(NSRange(location: 0, length: 0))
            }
        }
        setParticipating(selectedViews)
    }

    func hasSelection(for view: MacSelectableTextView) -> Bool {
        if isParticipatingOrOwner(view) {
            return participating.compactMap(\.view).contains { $0.selectedRange().length > 0 }
                || view.selectedRange().length > 0
        }
        return view.selectedRange().length > 0
    }

    func combinedPlainText(for view: MacSelectableTextView) -> String {
        guard isParticipatingOrOwner(view) else {
            return view.ownSelectedPlainText()
        }
        let views = selectedViewsInVisualOrder(fallback: view)
        return views
            .map { $0.ownSelectedPlainText() }
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
    }

    private func isParticipatingOrOwner(_ view: MacSelectableTextView) -> Bool {
        owner === view || participating.contains { $0.view === view }
    }

    private func selectedViewsInVisualOrder(fallback: MacSelectableTextView) -> [MacSelectableTextView] {
        let active = participating.compactMap(\.view).filter { $0.selectedRange().length > 0 }
        guard !active.isEmpty else {
            return fallback.selectedRange().length > 0 ? [fallback] : []
        }
        guard active.count > 1,
              let container = activeContainer ?? Self.selectionContainer(for: fallback) else {
            return active
        }
        return active.sorted { a, b in
            let ra = Self.visualRect(of: a, in: container)
            let rb = Self.visualRect(of: b, in: container)
            if abs(ra.minY - rb.minY) > 0.5 { return ra.minY < rb.minY }
            return ra.minX < rb.minX
        }
    }

    private func candidateViews(in container: NSView) -> [MacSelectableTextView] {
        registered.removeAll { $0.view == nil }
        return registered.compactMap { entry -> MacSelectableTextView? in
            guard let v = entry.view,
                  let win = v.window, win === container.window,
                  !v.isHiddenOrHasHiddenAncestor,
                  !v.bounds.isEmpty,
                  v.selectableLength > 0,
                  Self.selectionContainer(for: v) === container else {
                return nil
            }
            return v
        }.sorted { a, b in
            let ra = Self.visualRect(of: a, in: container)
            let rb = Self.visualRect(of: b, in: container)
            if abs(ra.minY - rb.minY) > 0.5 { return ra.minY < rb.minY }
            return ra.minX < rb.minX
        }
    }

    private func setParticipating(_ views: [MacSelectableTextView]) {
        let newIDs = Set(views.map(ObjectIdentifier.init))
        for old in participating.compactMap(\.view) where !newIDs.contains(ObjectIdentifier(old)) {
            if old.isInActiveSelection {
                old.isInActiveSelection = false
                old.needsDisplay = true
            }
        }
        participating = views.map(WeakView.init)
        for v in views {
            if !v.isInActiveSelection {
                v.isInActiveSelection = true
                v.needsDisplay = true
            }
        }
    }

    private func redrawParticipating() {
        for v in participating.compactMap(\.view) {
            v.needsDisplay = true
        }
    }
}

typealias ActiveProseSelection = ProseSelectionCoordinator

/// TextKit 1 `NSLayoutManagerDelegate` that strips trailing `lineSpacing` on line fragments ending a
/// paragraph (`\n`) or ending the text storage, matching SwiftUI's `Text.lineSpacing` so inter-block
/// spacing is governed strictly by `paragraphSpacingBefore` and single-line user bubbles carry no
/// trailing dead space.
final class MacProseLayoutDelegate: NSObject, NSLayoutManagerDelegate {
    func layoutManager(
        _ layoutManager: NSLayoutManager,
        lineSpacingAfterGlyphAt glyphIndex: Int,
        withProposedLineFragmentRect rect: NSRect
    ) -> CGFloat {
        guard let storage = layoutManager.textStorage, storage.length > 0 else { return 0 }
        let charIndex = layoutManager.characterIndexForGlyph(at: glyphIndex)
        guard charIndex < storage.length else { return 0 }
        let isStorageEnd = charIndex + 1 >= storage.length
        let ch = (storage.string as NSString).character(at: charIndex)
        if isStorageEnd || ch == 0x000A { return 0 }
        guard let para = storage.attribute(.paragraphStyle, at: charIndex, effectiveRange: nil) as? NSParagraphStyle else {
            return 0
        }
        return para.lineSpacing
    }
}

/// TextKit 1 layout manager drawing rounded `ProseChips`, blockquote vertical rails, and Wiki section
/// heading dividers *before* `super.drawBackground` so AppKit's selection highlight remains cleanly
/// visible over chips and highlights.
final class ProseChipLayoutManager: NSLayoutManager {
    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        if NSGraphicsContext.current != nil {
            NSGraphicsContext.saveGraphicsState()
            drawProseChips(forGlyphRange: glyphsToShow, at: origin)
            drawQuoteBars(forGlyphRange: glyphsToShow, at: origin)
            drawSectionDividers(forGlyphRange: glyphsToShow, at: origin)
            NSGraphicsContext.restoreGraphicsState()
        }
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
    }

    override func fillBackgroundRectArray(
        _ rectArray: UnsafePointer<NSRect>,
        count rectCount: Int,
        forCharacterRange charRange: NSRange,
        color: NSColor
    ) {
        var drawColor = color
        if let tv = firstTextView as? MacSelectableTextView,
           tv.isInActiveSelection,
           tv.window?.isKeyWindow == true,
           tv.window?.firstResponder !== tv,
           NSIntersectionRange(charRange, tv.selectedRange()).length > 0 {
            // Preserve explicit `.backgroundColor` runs (such as Wiki sentence marks); promote
            // only AppKit's inactive-selection grey to the active accent highlight.
            let attrBg: NSColor? = (charRange.location < (textStorage?.length ?? 0))
                ? (textStorage?.attribute(.backgroundColor, at: charRange.location, effectiveRange: nil) as? NSColor)
                : nil
            if attrBg == nil || (attrBg !== color && attrBg != color) {
                drawColor = NSColor.selectedTextBackgroundColor
            }
        }
        super.fillBackgroundRectArray(rectArray, count: rectCount, forCharacterRange: charRange, color: drawColor)
    }

    /// Compute the drawn rounded-rect frames for every chip slice in `glyphsToShow`. Exposed
    /// internally so `OrbitAppTests` can assert wrapped chip gutter clamping directly.
    func chipRects(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) -> [(chip: MacProseChipAttr, rect: CGRect)] {
        guard let storage = textStorage, let container = textContainers.first, glyphsToShow.length > 0 else {
            return []
        }
        let visibleChars = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        var out: [(MacProseChipAttr, CGRect)] = []
        storage.enumerateAttribute(.orbitProseChip, in: visibleChars, options: []) { value, attrRange, _ in
            guard let chip = value as? MacProseChipAttr, attrRange.length > 0 else { return }
            // Expand to the full chip range in case only part of a wrapped chip is in `visibleChars`,
            // so `isFirstLine` / `isLastLine` decisions stay accurate during partial redraws.
            var fullRange = NSRange(location: 0, length: 0)
            _ = storage.attribute(.orbitProseChip, at: attrRange.location,
                                  longestEffectiveRange: &fullRange,
                                  in: NSRange(location: 0, length: storage.length))
            let chipGlyphs = glyphRange(forCharacterRange: fullRange, actualCharacterRange: nil)
            guard chipGlyphs.length > 0 else { return }
            let para = (storage.attribute(.paragraphStyle, at: fullRange.location, effectiveRange: nil) as? NSParagraphStyle)
                ?? NSParagraphStyle.default

            var slices: [(glyphRange: NSRange, lineRect: CGRect)] = []
            var idx = chipGlyphs.location
            let end = NSMaxRange(chipGlyphs)
            while idx < end {
                var effective = NSRange(location: 0, length: 0)
                let lineRect = lineFragmentRect(forGlyphAt: idx, effectiveRange: &effective, withoutAdditionalLayout: true)
                let s = max(idx, effective.location)
                let e = min(end, NSMaxRange(effective))
                if e > s {
                    slices.append((NSRange(location: s, length: e - s), lineRect))
                }
                idx = max(NSMaxRange(effective), idx + 1)
            }
            let verticalPad: CGFloat = 2.0
            for (sliceIdx, slice) in slices.enumerated() {
                let isFirst = sliceIdx == 0
                let isLast = sliceIdx == slices.count - 1
                let glyphBounds = boundingRect(forGlyphRange: slice.glyphRange, in: container)
                let firstGlyphLoc = location(forGlyphAt: slice.glyphRange.location)
                let baselineY = origin.y + slice.lineRect.origin.y + firstGlyphLoc.y
                let chipTop = max(origin.y, baselineY - chip.font.ascender - verticalPad)
                let chipBottom = baselineY - chip.font.descender + verticalPad

                // Clamp every slice (especially wrapped continuation lines in hanging-indented lists)
                // to the actual first-glyph X and paragraph indent so chips never bleed into the gutter.
                let paraIndentX = origin.x + (isFirst ? para.firstLineHeadIndent : para.headIndent)
                let firstGlyphX = origin.x + slice.lineRect.origin.x + firstGlyphLoc.x
                let actualStartX = max(origin.x + glyphBounds.minX, firstGlyphX, paraIndentX)
                let actualEndX = max(actualStartX, origin.x + glyphBounds.maxX)

                let leftRoom = max(0, actualStartX - paraIndentX)
                let leftPad = isFirst ? min(chip.kind.padding, leftRoom) : min(2, leftRoom)
                let rightAdjust: CGFloat = isLast ? -(ProseChipKind.outerGap + chip.trailingSkip) : 2
                let rect = CGRect(
                    x: actualStartX - leftPad,
                    y: chipTop,
                    width: max(4, (actualEndX - actualStartX) + leftPad + rightAdjust),
                    height: max(12, chipBottom - chipTop)
                )
                out.append((chip, rect))
            }
        }
        return out
    }

    private func drawProseChips(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        for (chip, rect) in chipRects(forGlyphRange: glyphsToShow, at: origin) {
            let strokeWidth: CGFloat = chip.muted ? 0.75 : 1
            let insetRect = rect.insetBy(dx: strokeWidth / 2, dy: strokeWidth / 2)
            let path = NSBezierPath(roundedRect: insetRect, xRadius: chip.kind.radius, yRadius: chip.kind.radius)
            chip.kind.nsFill(muted: chip.muted).setFill()
            path.fill()
            chip.kind.nsRing(muted: chip.muted).setStroke()
            path.lineWidth = strokeWidth
            path.stroke()
        }
    }

    private func drawQuoteBars(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        guard let storage = textStorage, glyphsToShow.length > 0 else { return }
        let visibleChars = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        storage.enumerateAttribute(.orbitQuoteBar, in: visibleChars, options: []) { value, attrRange, _ in
            guard let barX = value as? CGFloat, attrRange.length > 0 else { return }
            var fullRange = NSRange(location: 0, length: 0)
            _ = storage.attribute(.orbitQuoteBar, at: attrRange.location,
                                  longestEffectiveRange: &fullRange,
                                  in: NSRange(location: 0, length: storage.length))
            let quoteGlyphs = glyphRange(forCharacterRange: fullRange, actualCharacterRange: nil)
            guard quoteGlyphs.length > 0 else { return }
            let firstRect = lineFragmentUsedRect(forGlyphAt: quoteGlyphs.location, effectiveRange: nil, withoutAdditionalLayout: true)
            let lastGlyph = NSMaxRange(quoteGlyphs) - 1
            let lastRect = lineFragmentUsedRect(forGlyphAt: lastGlyph, effectiveRange: nil, withoutAdditionalLayout: true)
            let top = origin.y + firstRect.minY + 1
            let bottom = origin.y + lastRect.maxY - 1
            guard bottom > top else { return }
            let bar = CGRect(x: origin.x + barX, y: top, width: 3, height: bottom - top)
            NSColor.orbitQuoteBar.setFill()
            NSBezierPath(roundedRect: bar, xRadius: 1.5, yRadius: 1.5).fill()
        }
    }

    private func drawSectionDividers(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        guard let storage = textStorage, let container = textContainers.first, glyphsToShow.length > 0 else { return }
        let visibleChars = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        storage.enumerateAttribute(.orbitSectionDivider, in: visibleChars, options: []) { value, attrRange, _ in
            guard (value as? Bool) == true, attrRange.length > 0 else { return }
            let headingGlyphs = glyphRange(forCharacterRange: attrRange, actualCharacterRange: nil)
            guard headingGlyphs.length > 0 else { return }
            let lastGlyph = NSMaxRange(headingGlyphs) - 1
            let lastRect = lineFragmentUsedRect(forGlyphAt: lastGlyph, effectiveRange: nil, withoutAdditionalLayout: true)
            let lineWidth = container.containerSize.width.isFinite && container.containerSize.width < 90_000
                ? container.containerSize.width
                : usedRect(for: container).width
            let lineRect = CGRect(x: origin.x, y: origin.y + lastRect.maxY + 5, width: max(0, lineWidth), height: 1)
            NSColor.orbitBorderSubtle.setFill()
            lineRect.fill()
        }
    }
}

/// Read-only, non-scrolling TextKit 1 `NSTextView` backing `SelectableText` and
/// `MacAttributedSelectableText`. Cleans layout sentinels on Copy, clears stale selections across
/// sibling prose views, and exposes optional per-location context menu items (e.g. Wiki `Ask`).
final class MacSelectableTextView: NSTextView {
    /// Finite upper bound for unbounded `sizeThatFits(.unspecified)` probes — avoids CoreText
    /// coordinate overflows that `.greatestFiniteMagnitude` can trigger with tabs and indents.
    static let unboundedWidth: CGFloat = 100_000
    static let unboundedHeight: CGFloat = 10_000_000

    let proseLayoutManager: ProseChipLayoutManager
    private let layoutDelegate = MacProseLayoutDelegate()
    /// Whether lines wrap to `bounds.width`. Fenced code blocks set `false` so long lines stay
    /// unwrapped inside their `HorizontalScrollView` while still joining cross-view selection.
    var wraps: Bool = true
    /// True while this view participates in the active selection in `ProseSelectionCoordinator`,
    /// letting `ProseChipLayoutManager` paint active accent blue even when a sibling view owns focus.
    var isInActiveSelection: Bool = false
    /// Optional context-menu item builder given the right-clicked (or selection-start) character index.
    var contextMenuItemProvider: ((Int) -> NSMenuItem?)?

    init() {
        let storage = NSTextStorage()
        let lm = ProseChipLayoutManager()
        lm.allowsNonContiguousLayout = false
        storage.addLayoutManager(lm)
        let container = NSTextContainer(size: NSSize(width: Self.unboundedWidth, height: Self.unboundedHeight))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        container.heightTracksTextView = false
        lm.addTextContainer(container)
        self.proseLayoutManager = lm
        super.init(frame: .zero, textContainer: container)
        lm.delegate = layoutDelegate

        isEditable = false
        isSelectable = true
        isRichText = true
        drawsBackground = false
        backgroundColor = .clear
        textContainerInset = .zero
        isVerticallyResizable = false
        isHorizontallyResizable = false
        autoresizingMask = []
        importsGraphics = false
        isAutomaticLinkDetectionEnabled = false
        isAutomaticDataDetectionEnabled = false
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
        isAutomaticSpellingCorrectionEnabled = false
        usesAdaptiveColorMappingForDarkAppearance = false
        linkTextAttributes = [.cursor: NSCursor.pointingHand]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            ProseSelectionCoordinator.shared.register(self)
        } else {
            ProseSelectionCoordinator.shared.unregister(self)
        }
    }

    override func layout() {
        super.layout()
        if let container = textContainer {
            let targetWidth = wraps ? bounds.width : Self.unboundedWidth
            if targetWidth > 0, abs(container.containerSize.width - targetWidth) > 0.25 {
                container.containerSize = NSSize(width: targetWidth, height: Self.unboundedHeight)
            }
        }
    }

    /// Set while `accessibilityChildren` names citations: a link asked for its label asks this view for its children.
    private var namesCitations = false

    /// AppKit gives each link an element that says the link's characters. A citation's is a picture, so it gets its label.
    override func accessibilityChildren() -> [Any]? {
        let children = super.accessibilityChildren()
        guard !namesCitations, let storage = textStorage else { return children }
        var labels: [String] = []
        storage.enumerateAttribute(.orbitCitation, in: NSRange(location: 0, length: storage.length)) { words, range, _ in
            let attrs = storage.attributes(at: range.location, effectiveRange: nil)
            guard words != nil, attrs[.link] != nil, let mark = attrs[.attachment] as? NSTextAttachment else { return }
            labels.append(mark.image?.accessibilityDescription ?? "")
        }
        guard !labels.isEmpty else { return children }
        namesCitations = true
        defer { namesCitations = false }
        let marks = (children ?? []).compactMap { $0 as? NSAccessibilityProtocol }
            .filter { $0.accessibilityRole() == .link && $0.accessibilityLabel() == "\u{FFFC}" }
        for (mark, label) in zip(marks, labels) { mark.setAccessibilityLabel(label) }
        return children
    }

    /// Length of the selectable content, excluding any trailing `.orbitMarkdownTail` control
    /// ("  Translated · Show original") so dragging to the end of a translated message never
    /// visually highlights the translation toggle while keeping its link clickable.
    var selectableLength: Int {
        guard let storage = textStorage, storage.length > 0 else { return 0 }
        let last = storage.length - 1
        guard (storage.attribute(.orbitMarkdownTail, at: last, effectiveRange: nil) as? Bool) == true else {
            return storage.length
        }
        var tailRange = NSRange(location: 0, length: 0)
        _ = storage.attribute(
            .orbitMarkdownTail,
            at: last,
            longestEffectiveRange: &tailRange,
            in: NSRange(location: 0, length: storage.length)
        )
        return tailRange.location
    }

    func clampSelectionToSelectableLength() {
        let limit = selectableLength
        let sel = selectedRange()
        guard sel.location > limit || NSMaxRange(sel) > limit else { return }
        let loc = min(sel.location, limit)
        let len = max(0, min(NSMaxRange(sel), limit) - loc)
        setSelectedRange(NSRange(location: loc, length: len))
    }

    func clampedCharIndex(forContainerPoint containerPoint: NSPoint, in container: NSView) -> Int {
        guard let storage = textStorage, storage.length > 0 else { return 0 }
        let local = convert(containerPoint, from: container)
        let clamped = NSPoint(
            x: min(max(local.x, 0), max(0, bounds.width)),
            y: min(max(local.y, 0), max(0, bounds.height))
        )
        let idx = characterIndexForInsertion(at: clamped)
        return min(max(0, idx), selectableLength)
    }

    func linkAt(localPoint: NSPoint) -> (link: Any, charIndex: Int)? {
        guard let storage = textStorage, storage.length > 0, let container = textContainer else { return nil }
        var fraction: CGFloat = 0
        let glyphIndex = proseLayoutManager.glyphIndex(
            for: localPoint,
            in: container,
            fractionOfDistanceThroughGlyph: &fraction
        )
        guard glyphIndex < proseLayoutManager.numberOfGlyphs else { return nil }
        let glyphRect = proseLayoutManager.boundingRect(
            forGlyphRange: NSRange(location: glyphIndex, length: 1),
            in: container
        )
        guard glyphRect.insetBy(dx: -2, dy: -2).contains(localPoint) else { return nil }
        let charIndex = proseLayoutManager.characterIndexForGlyph(at: glyphIndex)
        guard charIndex < storage.length,
              let link = storage.attribute(.link, at: charIndex, effectiveRange: nil) else {
            return nil
        }
        return (link, charIndex)
    }

    override func mouseDown(with event: NSEvent) {
        if event.modifierFlags.contains(.control) {
            super.mouseDown(with: event)
            return
        }
        guard let window else {
            super.mouseDown(with: event)
            return
        }
        let coordinator = ProseSelectionCoordinator.shared
        if event.clickCount >= 2 {
            coordinator.activate(self)
            super.mouseDown(with: event)
            clampSelectionToSelectableLength()
            return
        }

        let downInWindow = event.locationInWindow
        let localDown = convert(downInWindow, from: nil)
        let hitLink = linkAt(localPoint: localDown)
        let container = ProseSelectionCoordinator.selectionContainer(for: self) ?? window.contentView ?? self
        let scrollDoc = ProseSelectionCoordinator.outerVerticalScrollView(for: self)?.documentView
        let downInContainer = container.convert(downInWindow, from: nil)
        let extendShift = event.modifierFlags.contains(.shift) && coordinator.canExtendSelection(in: container)

        coordinator.whileTransitioningFirstResponder {
            window.makeFirstResponder(self)
        }

        if extendShift {
            coordinator.updateDragSelection(to: downInContainer, in: container, owner: self)
        } else {
            coordinator.beginDragSelection(anchorPoint: downInContainer, in: container, owner: self)
        }

        var dragged = extendShift
        var lastDragEvent = event
        var periodicStarted = false
        defer {
            if periodicStarted { NSEvent.stopPeriodicEvents() }
        }

        while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp, .periodic]) {
            switch next.type {
            case .leftMouseDragged:
                lastDragEvent = next
                let curInWindow = next.locationInWindow
                if !dragged && hypot(curInWindow.x - downInWindow.x, curInWindow.y - downInWindow.y) >= 3 {
                    dragged = true
                    NSEvent.startPeriodicEvents(afterDelay: 0.05, withPeriod: 0.05)
                    periodicStarted = true
                }
                if dragged {
                    if let scrollDoc {
                        _ = scrollDoc.autoscroll(with: next)
                    }
                    let curInContainer = container.convert(curInWindow, from: nil)
                    coordinator.updateDragSelection(to: curInContainer, in: container, owner: self)
                }
            case .periodic:
                if dragged, let scrollDoc {
                    if scrollDoc.autoscroll(with: lastDragEvent) {
                        let curInWindow = window.mouseLocationOutsideOfEventStream
                        let curInContainer = container.convert(curInWindow, from: nil)
                        coordinator.updateDragSelection(to: curInContainer, in: container, owner: self)
                    }
                }
            case .leftMouseUp:
                if !dragged, let hitLink {
                    _ = delegate?.textView?(self, clickedOnLink: hitLink.link, at: hitLink.charIndex)
                }
                return
            default:
                break
            }
        }
    }

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        if ok && !ProseSelectionCoordinator.shared.isTransitioningFirstResponder {
            ProseSelectionCoordinator.shared.activate(self)
        }
        return ok
    }

    override func resignFirstResponder() -> Bool {
        let ok = super.resignFirstResponder()
        if ok {
            // Clear stale selection across all participating views once focus moves to another
            // control in the same window (e.g. clicking the composer). AppKit keeps firstResponder
            // intact during right-click context menus and Cmd+Tab app switches.
            ProseSelectionCoordinator.shared.clearSelection(ifOwnedBy: self)
        }
        return ok
    }

    override func selectAll(_ sender: Any?) {
        ProseSelectionCoordinator.shared.activate(self)
        setSelectedRange(NSRange(location: 0, length: selectableLength))
    }

    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(copy(_:)) {
            return ProseSelectionCoordinator.shared.hasSelection(for: self)
        }
        return super.validateUserInterfaceItem(item)
    }

    override var writablePasteboardTypes: [NSPasteboard.PasteboardType] { [.string] }

    override func writeSelection(to pboard: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool {
        guard types.contains(.string) else { return false }
        let clean = selectedPlainText()
        guard !clean.isEmpty else { return false }
        pboard.declareTypes([.string], owner: nil)
        return pboard.setString(clean, forType: .string)
    }

    override func copy(_ sender: Any?) {
        let clean = selectedPlainText()
        guard !clean.isEmpty else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(clean, forType: .string)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        if let provider = contextMenuItemProvider {
            let charIndex: Int
            let sel = selectedRange()
            if sel.length > 0 {
                charIndex = sel.location
            } else {
                let point = convert(event.locationInWindow, from: nil)
                charIndex = characterIndexForInsertion(at: point)
            }
            if let item = provider(charIndex) {
                if !menu.items.isEmpty {
                    menu.insertItem(.separator(), at: 0)
                }
                menu.insertItem(item, at: 0)
            }
        }
        return menu
    }

    /// Plain text of the active selection, combining all views in top-to-bottom order when this
    /// view participates in a cross-view selection, or returning this view's own selection alone.
    func selectedPlainText() -> String {
        ProseSelectionCoordinator.shared.combinedPlainText(for: self)
    }

    func ownSelectedPlainText() -> String {
        guard let storage = textStorage else { return "" }
        let ranges = selectedRanges.map(\.rangeValue).filter { $0.length > 0 }
        guard !ranges.isEmpty else { return "" }
        return ranges
            .map { range -> String in
                let clamped = NSIntersectionRange(range, NSRange(location: 0, length: storage.length))
                guard clamped.length > 0 else { return "" }
                return Self.plainText(for: storage.attributedSubstring(from: clamped))
            }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
    }

    /// Clean layout sentinels out of a selected attributed substring so copied prose pastes naturally:
    /// - drops invisible leading chip spacers (`.orbitChipSpacer`), paperclip/checkbox glyphs
    ///   (`.orbitDropOnCopy`), and trailing `MarkdownTail` actions (`.orbitMarkdownTail`);
    /// - turns list-marker tabs (`.orbitMarkerTab`) into a single space (or drops them right after a
    ///   dropped checkbox);
    /// - converts soft line breaks (`\u{2028}`) back into `\n`.
    static func plainText(for attributed: NSAttributedString) -> String {
        guard attributed.length > 0 else { return "" }
        var out = ""
        var justDroppedCheckbox = false
        let full = NSRange(location: 0, length: attributed.length)
        attributed.enumerateAttributes(in: full, options: []) { attrs, range, _ in
            if (attrs[.orbitMarkdownTail] as? Bool) == true { return }
            if (attrs[.orbitChipSpacer] as? Bool) == true { return }
            if let words = attrs[.orbitCitation] as? String {
                justDroppedCheckbox = false
                out += words
                return
            }
            if (attrs[.orbitDropOnCopy] as? Bool) == true {
                let raw = (attributed.string as NSString).substring(with: range)
                if raw == "\u{FFFC}" { justDroppedCheckbox = true }
                return
            }
            if (attrs[.orbitMarkerTab] as? Bool) == true {
                if !justDroppedCheckbox { out += " " }
                justDroppedCheckbox = false
                return
            }
            justDroppedCheckbox = false
            let piece = (attributed.string as NSString).substring(with: range)
                .replacingOccurrences(of: "\u{2028}", with: "\n")
                .replacingOccurrences(of: "\u{FFFC}", with: "")
            out += piece
        }
        return out
    }
}

/// Reusable read-only, self-sizing macOS `NSTextView` wrapper for prebuilt `NSAttributedString`
/// documents (used by `MacWikiDocPage` and `MacWikiArticlePage`, and sharing the exact same TextKit 1
/// engine, selection coordinator, and link routing as `SelectableText`).
struct MacAttributedSelectableText: NSViewRepresentable {
    let attributedText: NSAttributedString
    let renderKey: Int
    var fillWidth: Bool = true
    var wraps: Bool = true
    var contextMenuItemProvider: ((Int) -> NSMenuItem?)? = nil

    @Environment(\.openURL) private var openURL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> MacSelectableTextView {
        let tv = MacSelectableTextView()
        tv.wraps = wraps
        tv.delegate = context.coordinator
        return tv
    }

    func updateNSView(_ tv: MacSelectableTextView, context: Context) {
        context.coordinator.openURL = openURL
        tv.contextMenuItemProvider = contextMenuItemProvider
        if tv.wraps != wraps {
            tv.wraps = wraps
            tv.needsLayout = true
        }
        guard context.coordinator.key != renderKey else { return }
        context.coordinator.key = renderKey
        context.coordinator.measuredKey = nil
        context.coordinator.measured = [:]
        let priorSelection = tv.selectedRange()
        let sameString = tv.textStorage?.string == attributedText.string
        tv.textStorage?.setAttributedString(attributedText)
        if sameString, priorSelection.length > 0, NSMaxRange(priorSelection) <= attributedText.length {
            tv.setSelectedRange(priorSelection)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacSelectableTextView, context: Context) -> CGSize? {
        guard let storage = nsView.textStorage, storage.length > 0,
              let container = nsView.textContainer else {
            return CGSize(width: 0, height: 0)
        }
        let maxWidth: CGFloat
        if wraps, let w = proposal.width, w.isFinite, w > 0 {
            maxWidth = w
        } else {
            maxWidth = MacSelectableTextView.unboundedWidth
        }
        let coordinator = context.coordinator
        let current = coordinator.key == renderKey
        if current, coordinator.measuredKey == renderKey, let cached = coordinator.measured[maxWidth] {
            return cached
        }
        let previousSize = container.containerSize
        container.containerSize = NSSize(width: maxWidth, height: MacSelectableTextView.unboundedHeight)
        nsView.proseLayoutManager.ensureLayout(for: container)
        let used = nsView.proseLayoutManager.usedRect(for: container)
        container.containerSize = previousSize

        let naturalWidth = ceil(used.maxX)
        let width: CGFloat
        if !wraps {
            width = naturalWidth
        } else if fillWidth, let w = proposal.width, w.isFinite, w > 0 {
            width = w
        } else {
            width = min(maxWidth, naturalWidth)
        }
        let size = CGSize(width: width, height: ceil(used.height))
        if current {
            if coordinator.measuredKey != renderKey {
                coordinator.measuredKey = renderKey
                coordinator.measured = [:]
            }
            coordinator.measured[maxWidth] = size
        }
        return size
    }

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var key: Int?
        var measuredKey: Int?
        var measured: [CGFloat: CGSize] = [:]
        var openURL: OpenURLAction?

        func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
            let url: URL?
            if let u = link as? URL {
                url = u
            } else if let s = link as? String {
                url = URL(string: s)
            } else {
                url = nil
            }
            guard let url else { return true }
            if url.scheme == "orbit-footnote" || url.scheme == "orbit-mark" || ExternalLink.mayLeaveTheApp(url) {
                openURL?(url)
            }
            return true
        }
    }
}

/// Read-only, self-sizing macOS TextKit 1 `NSTextView` rendering one or more coalesced `ProseSegment`s
/// with native multi-line selection, rounded `ProseChips`, blockquote rails, and link/file routing.
struct SelectableText: NSViewRepresentable {
    let segments: [ProseSegment]
    var ink: ProseInk = .transcript
    var fillWidth: Bool = true
    var tail: MarkdownTail? = nil

    init(text: String, role: ProseRole = .body, ink: ProseInk = .transcript,
         fillWidth: Bool = true, markdown: Bool = false, codeBackground: Bool = true,
         leadingMarker: String? = nil) {
        self.segments = [ProseSegment(text: text, role: role, markdown: markdown,
                                      codeBackground: codeBackground, leadingMarker: leadingMarker)]
        self.ink = ink
        self.fillWidth = fillWidth
    }

    init(segments: [ProseSegment], ink: ProseInk = .transcript,
         fillWidth: Bool = true, tail: MarkdownTail? = nil) {
        self.segments = segments
        self.ink = ink
        self.fillWidth = fillWidth
        self.tail = tail
    }

    @Environment(\.colorScheme) private var colorScheme
    /// ⌘+ / ⌘−: read so the view is updated, and its baked fonts rebuilt, when the text size changes.
    @Environment(\.orbitTextScale) private var textScale
    @Environment(\.openURL) private var openURL
    @Environment(AttachmentImageStore.self) private var attachments: AttachmentImageStore?
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.openTextFilePreview) private var openFilePreview
    @Environment(\.sessionFindHighlight) private var findHighlight
    @Environment(\.citations) private var citations

    func makeCoordinator() -> Coordinator { Coordinator() }

    private var renderKey: Int {
        var hasher = Hasher()
        hasher.combine(segments)
        hasher.combine(ink)
        hasher.combine(tail)
        hasher.combine(colorScheme)
        hasher.combine(textScale)   // the fonts are baked at the text size of the build
        hasher.combine(sessionPreview?.sessionID)
        hasher.combine(findHighlight)
        hasher.combine(citations)
        return hasher.finalize()
    }

    private var wraps: Bool {
        !segments.allSatisfy { $0.role == .code }
    }

    func makeNSView(context: Context) -> MacSelectableTextView {
        let tv = MacSelectableTextView()
        tv.wraps = wraps
        tv.delegate = context.coordinator
        return tv
    }

    func updateNSView(_ tv: MacSelectableTextView, context: Context) {
        context.coordinator.attachments = attachments ?? app?.consoleRegistry?.attachments
        context.coordinator.app = app
        context.coordinator.segments = segments
        context.coordinator.opensOverConsole = context.environment.opensPagesOverConsole
        context.coordinator.opensOverPage = context.environment.opensTasksOverPage
        context.coordinator.sessionID = sessionPreview?.sessionID
        context.coordinator.openFilePreview = openFilePreview
        context.coordinator.openURL = openURL
        if tv.wraps != wraps {
            tv.wraps = wraps
            tv.needsLayout = true
        }

        let key = renderKey
        guard context.coordinator.key != key else { return }
        context.coordinator.key = key
        context.coordinator.measuredKey = nil
        context.coordinator.measured = [:]

        let built = NSMutableAttributedString(attributedString: Self.buildAttributedString(
            segments: segments,
            defaultInk: ink,
            tail: tail,
            sessionID: sessionPreview?.sessionID,
            dark: colorScheme == .dark,
            citations: citations
        ))
        Self.applyFindHighlight(to: built, context: findHighlight)
        let priorSelection = tv.selectedRange()
        let sameString = tv.textStorage?.string == built.string
        tv.textStorage?.setAttributedString(built)
        // Hovering in/out of a translated bubble flips `tail.shown` without changing the string;
        // preserve any live selection so leaving the bubble before ⌘C never clears what was selected.
        if sameString, priorSelection.length > 0, NSMaxRange(priorSelection) <= built.length {
            tv.setSelectedRange(priorSelection)
        }
    }

    private static func applyFindHighlight(to attr: NSMutableAttributedString, context: SessionFindHighlightContext?) {
        guard let context, !context.query.isEmpty, attr.length > 0 else { return }
        let ranges = SessionFindLogic.matchUTF16Ranges(in: attr.string, query: context.query)
        guard !ranges.isEmpty else { return }
        let allBg = NSColor(srgbRed: 250 / 255, green: 204 / 255, blue: 21 / 255, alpha: 0.42)
        let curBg = NSColor(srgbRed: 245 / 255, green: 166 / 255, blue: 35 / 255, alpha: 1)
        let curFg = NSColor(srgbRed: 31 / 255, green: 35 / 255, blue: 41 / 255, alpha: 1)
        for (idx, range) in ranges.enumerated() {
            guard NSMaxRange(range) <= attr.length else { continue }
            if context.isCurrentRow && idx == 0 {
                attr.addAttribute(.backgroundColor, value: curBg, range: range)
                attr.addAttribute(.foregroundColor, value: curFg, range: range)
            } else {
                attr.addAttribute(.backgroundColor, value: allBg, range: range)
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacSelectableTextView, context: Context) -> CGSize? {
        guard let storage = nsView.textStorage, storage.length > 0,
              let container = nsView.textContainer else {
            return CGSize(width: 0, height: 0)
        }
        let maxWidth: CGFloat
        if wraps, let w = proposal.width, w.isFinite, w > 0 {
            maxWidth = w
        } else {
            maxWidth = MacSelectableTextView.unboundedWidth
        }
        let coordinator = context.coordinator
        let key = renderKey
        let current = coordinator.key == key
        if current, coordinator.measuredKey == key, let cached = coordinator.measured[maxWidth] {
            return cached
        }
        let previousSize = container.containerSize
        container.containerSize = NSSize(width: maxWidth, height: MacSelectableTextView.unboundedHeight)
        nsView.proseLayoutManager.ensureLayout(for: container)
        let used = nsView.proseLayoutManager.usedRect(for: container)
        container.containerSize = previousSize

        let naturalWidth = ceil(used.maxX)
        let width: CGFloat
        if !wraps {
            width = naturalWidth
        } else if fillWidth, let w = proposal.width, w.isFinite, w > 0 {
            width = w
        } else {
            width = min(maxWidth, naturalWidth)
        }
        let size = CGSize(width: width, height: ceil(used.height))
        if current {
            if coordinator.measuredKey != key {
                coordinator.measuredKey = key
                coordinator.measured = [:]
            }
            coordinator.measured[maxWidth] = size
        }
        return size
    }

    // MARK: - Attributed string builder (macOS)

    private static let markerGap: CGFloat = 6
    private static let listGutter: CGFloat = 22
    private static let quoteBarInset: CGFloat = 11   // 3pt bar + 8pt gap

    /// Builds the unified `NSAttributedString` for a list of `ProseSegment`s. Exposed internally so
    /// `OrbitAppTests` can inspect attributes, chips, paragraph geometry, and Copy sanitization.
    static func buildAttributedString(
        segments: [ProseSegment],
        defaultInk: ProseInk = .transcript,
        tail: MarkdownTail? = nil,
        sessionID: String? = nil,
        dark: Bool = false,
        citations: [Int: AskCitation] = [:]
    ) -> NSAttributedString {
        let result = NSMutableAttributedString()
        var nextChipID = 0
        var lastMarkerIndent: CGFloat = 0
        for (i, seg) in segments.enumerated() {
            append(
                seg,
                into: result,
                color: (seg.ink ?? defaultInk).nsColor,
                sessionID: sessionID,
                dark: dark,
                citations: citations,
                nextChipID: &nextChipID,
                lastMarkerIndent: &lastMarkerIndent,
                trailingNewline: i < segments.count - 1
            )
        }
        if let tail { result.append(tailRun(tail, paragraphOf: result)) }
        return result
    }

    private static func tailRun(_ tail: MarkdownTail, paragraphOf text: NSAttributedString) -> NSAttributedString {
        var attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.orbitMeta,
            .foregroundColor: tail.shown ? NSColor.secondaryLabelColor : NSColor.clear,
            .orbitMarkdownTail: true,
        ]
        if text.length > 0, let para = text.attribute(.paragraphStyle, at: text.length - 1, effectiveRange: nil) {
            attributes[.paragraphStyle] = para
        }
        let run = NSMutableAttributedString(string: "  \(tail.lead) · ", attributes: attributes)
        var action = attributes
        action[.underlineStyle] = NSUnderlineStyle.single.rawValue
        if tail.shown { action[.link] = tail.url }
        run.append(NSAttributedString(string: tail.action, attributes: action))
        if let extra = tail.extra {
            run.append(NSAttributedString(string: " · ", attributes: attributes))
            var second = attributes
            second[.underlineStyle] = NSUnderlineStyle.single.rawValue
            if tail.shown { second[.link] = extra.url }
            run.append(NSAttributedString(string: extra.action, attributes: second))
        }
        return run
    }

    private static func append(
        _ seg: ProseSegment,
        into result: NSMutableAttributedString,
        color: NSColor,
        sessionID: String?,
        dark: Bool,
        citations: [Int: AskCitation],
        nextChipID: inout Int,
        lastMarkerIndent: inout CGFloat,
        trailingNewline: Bool
    ) {
        let base = baseFont(for: seg.role)
        let muted = seg.role == .bilingual
        let para = NSMutableParagraphStyle()
        para.lineSpacing = lineSpacing(for: seg.role)
        para.paragraphSpacingBefore = seg.spacingBefore

        let indentBase = CGFloat(seg.indent) * seg.indentStep
        let textIndentBase = seg.isQuote ? indentBase + quoteBarInset : indentBase
        if seg.alignWithPreviousMarker && lastMarkerIndent > textIndentBase {
            para.firstLineHeadIndent = lastMarkerIndent
            para.headIndent = lastMarkerIndent
        } else {
            para.firstLineHeadIndent = textIndentBase
            para.headIndent = textIndentBase
        }

        if let markerRun = markerRun(for: seg, font: base, ink: color, dark: dark) {
            // Web's `.md ol, .md ul { padding-left: 22px }`: an item's text starts 22pt in whatever its
            // marker, and the marker hangs right-aligned in that gutter like a browser's outside marker.
            let markerWidth = ceil(markerRun.size().width) + markerGap
            let tabLocation = textIndentBase + max(markerWidth, listGutter)
            para.firstLineHeadIndent = tabLocation - markerWidth
            para.headIndent = tabLocation
            lastMarkerIndent = tabLocation
            para.tabStops = [NSTextTab(textAlignment: .left, location: tabLocation, options: [:])]
            para.defaultTabInterval = markerWidth
            markerRun.append(NSAttributedString(string: "\t", attributes: [
                .font: base,
                .orbitMarkerTab: true,
            ]))
            markerRun.addAttribute(.paragraphStyle, value: para,
                                   range: NSRange(location: 0, length: markerRun.length))
            if seg.isQuote {
                markerRun.addAttribute(.orbitQuoteBar, value: indentBase,
                                       range: NSRange(location: 0, length: markerRun.length))
            }
            result.append(markerRun)
        } else if !seg.alignWithPreviousMarker {
            lastMarkerIndent = textIndentBase
        }

        let paraContentStart = result.length
        // Reuse the shared inline CommonMark + `LinkDetection` cache so scrolling, hover tail
        // flips, and session revisits avoid re-parsing unchanged paragraphs while existing Markdown
        // links still carry their `.link` attribute before chip emission below.
        let attributed = seg.markdown ? inlineMarkdownAttributed(seg.text) : AttributedString(seg.text)

        struct EmittedChip {
            var range: NSRange
            var attr: MacProseChipAttr
        }
        var chips: [EmittedChip] = []
        var activeFileURL: URL?
        var activeCodeChipIndex: Int?
        var activeRefURL: URL?
        // Each link drawn as an icon and a name, icon included, for the room beside it.
        var iconLinks: [NSRange] = []
        func extendIconLink() {
            iconLinks[iconLinks.count - 1].length = result.length - iconLinks[iconLinks.count - 1].location
        }

        for run in attributed.runs {
            let piece = String(attributed[run.range].characters).replacingOccurrences(of: "\n", with: "\u{2028}")
            guard !piece.isEmpty else { continue }
            let intent = run.inlinePresentationIntent

            if let citation = run.link.flatMap({ HelpAskLogic.citation(of: $0.absoluteString) }).flatMap({ citations[$0] }) {
                activeCodeChipIndex = nil
                activeFileURL = nil
                activeRefURL = nil
                let mark = NSMutableAttributedString(attachment: CitationMark.attachment(
                    citation, capHeight: base.capHeight, dark: dark, scale: 2))
                var attrs: [NSAttributedString.Key: Any] = [.font: base, .paragraphStyle: para, .orbitCitation: "[\(citation.n)]"]
                if let url = citation.url { attrs[.link] = url }
                if seg.isQuote { attrs[.orbitQuoteBar] = indentBase }
                mark.addAttributes(attrs, range: NSRange(location: 0, length: mark.length))
                result.append(mark)
                continue
            }

            if seg.markdown, let fileURL = run.link, AttachmentLink.isFileReference(fileURL) {
                activeCodeChipIndex = nil
                activeRefURL = nil
                let fFont = font(for: seg.role, intent: intent?.subtracting(.code))
                let clickable = isClickableFileReference(fileURL, sessionID: sessionID)
                let fileInk: NSColor = muted ? color : (clickable ? .orbitBrand : .orbitText2)
                let iconTint: NSColor = muted ? .orbitText3 : (clickable ? .orbitBrand : .orbitText3)
                if activeFileURL != fileURL {
                    activeFileURL = fileURL
                    iconLinks.append(NSRange(location: result.length, length: 0))
                    let clip = paperclipAttachment(font: fFont, para: para, tint: iconTint,
                                                   link: clickable ? fileURL : nil,
                                                   quoteBarX: seg.isQuote ? indentBase : nil,
                                                   dark: dark)
                    result.append(clip)
                }
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: fFont,
                    .foregroundColor: fileInk,
                    .paragraphStyle: para,
                ]
                if intent?.contains(.strikethrough) == true {
                    attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                }
                if clickable { attrs[.link] = fileURL }
                if seg.isQuote { attrs[.orbitQuoteBar] = indentBase }
                result.append(NSAttributedString(string: piece, attributes: attrs))
                extendIconLink()
                continue
            }

            activeFileURL = nil
            let liveLink: URL? = run.link.flatMap { url in
                (ReferenceLink.isInert(url) || ExternalLink.isDead(url)) ? nil : url
            }
            let isCode = seg.markdown && seg.codeBackground && intent?.contains(.code) == true
            let refKind = !isCode ? liveLink.flatMap(ComposerReferenceKind.from(url:)) : nil

            let runFont = font(for: seg.role, intent: intent)
            var attrs: [NSAttributedString.Key: Any] = [
                .font: runFont,
                .foregroundColor: color,
                .paragraphStyle: para,
            ]
            if intent?.contains(.strikethrough) == true {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let link = liveLink {
                attrs[.link] = link
                attrs[.foregroundColor] = NSColor.orbitBrand
            }
            if seg.isQuote { attrs[.orbitQuoteBar] = indentBase }

            let runStart = result.length
            let runLen = (piece as NSString).length
            if isCode {
                activeRefURL = nil
                if let idx = activeCodeChipIndex {
                    attrs[.orbitProseChip] = chips[idx].attr
                    result.append(NSAttributedString(string: piece, attributes: attrs))
                    chips[idx].range.length = result.length - chips[idx].range.location
                } else {
                    let chipAttr = MacProseChipAttr(id: nextChipID, kind: .code, font: runFont, muted: muted)
                    nextChipID += 1
                    attrs[.orbitProseChip] = chipAttr
                    result.append(NSAttributedString(string: piece, attributes: attrs))
                    chips.append(EmittedChip(range: NSRange(location: runStart, length: runLen), attr: chipAttr))
                    activeCodeChipIndex = chips.count - 1
                }
            } else if let refKind, let url = liveLink {
                // An inline Orbit reference reads as the composer's chip does: its kind's icon,
                // then the title in the link colour, with no pill (web `.md-reference` parity).
                activeCodeChipIndex = nil
                if activeRefURL != url {
                    iconLinks.append(NSRange(location: result.length, length: 0))
                    let icon = referenceIconAttachment(
                        kind: refKind,
                        font: runFont,
                        para: para,
                        link: url,
                        quoteBarX: seg.isQuote ? indentBase : nil,
                        dark: dark
                    )
                    result.append(icon)
                    activeRefURL = url
                }
                result.append(NSAttributedString(string: piece, attributes: attrs))
                extendIconLink()
            } else if seg.role == .tableCell, let url = liveLink, DriveLogic.linkedEntryID(url.absoluteString) != nil {
                // In a table a drive link carries the paperclip an upload beside it does.
                activeCodeChipIndex = nil
                if activeRefURL != url {
                    iconLinks.append(NSRange(location: result.length, length: 0))
                    result.append(paperclipAttachment(font: runFont, para: para, tint: .orbitBrand, link: url,
                                                      quoteBarX: nil, dark: dark))
                    activeRefURL = url
                }
                result.append(NSAttributedString(string: piece, attributes: attrs))
                extendIconLink()
            } else {
                activeCodeChipIndex = nil
                activeRefURL = nil
                result.append(NSAttributedString(string: piece, attributes: attrs))
            }
        }

        // Before the chips, whose leading spacers move what follows them.
        addLinkGaps(iconLinks, contentStart: paraContentStart, em: base.pointSize, to: result)

        // Apply horizontal padding/breathing room around each chip in reverse order so inserting a
        // leading spacer attachment at paragraph/line start never shifts earlier chip ranges.
        let gap = ProseChipKind.outerGap
        for chip in chips.reversed() where chip.range.length > 0 {
            let pad = chip.attr.kind.padding
            let lastCharIdx = NSMaxRange(chip.range) - 1
            let existingLastKern = (result.attribute(.kern, at: lastCharIdx, effectiveRange: nil) as? CGFloat) ?? 0
            result.addAttribute(.kern, value: existingLastKern + pad + gap,
                                range: NSRange(location: lastCharIdx, length: 1))

            let needsLeadingSpacer: Bool
            if chip.range.location <= paraContentStart {
                needsLeadingSpacer = true
            } else {
                let prevChar = (result.string as NSString).character(at: chip.range.location - 1)
                needsLeadingSpacer = prevChar == 0x2028 || prevChar == 0x000A || prevChar == 0x0009
            }
            if needsLeadingSpacer {
                let spacer = chipSpacerAttachment(width: pad, font: base, para: para,
                                                  quoteBarX: seg.isQuote ? indentBase : nil)
                result.insert(spacer, at: chip.range.location)
            } else {
                let prevIdx = chip.range.location - 1
                let existingPrevKern = (result.attribute(.kern, at: prevIdx, effectiveRange: nil) as? CGFloat) ?? 0
                result.addAttribute(.kern, value: existingPrevKern + pad + gap,
                                    range: NSRange(location: prevIdx, length: 1))
                // If another chip ends immediately before this chip, tell it to stop short of our leading room.
                if let prevChip = result.attribute(.orbitProseChip, at: prevIdx, effectiveRange: nil) as? MacProseChipAttr {
                    prevChip.trailingSkip += pad + gap
                }
            }
        }

        if trailingNewline {
            var nlAttrs: [NSAttributedString.Key: Any] = [.font: base, .paragraphStyle: para]
            if seg.isQuote { nlAttrs[.orbitQuoteBar] = indentBase }
            result.append(NSAttributedString(string: "\n", attributes: nlAttrs))
        }
    }

    private static func isClickableFileReference(_ url: URL, sessionID: String?) -> Bool {
        if AttachmentLink.attachmentID(url) != nil { return true }
        guard let sessionID else { return false }
        if AttachmentLink.runnerArtifactPath(url, sessionID: sessionID) != nil { return true }
        return AttachmentLink.checkoutRelativeFilePath(url.absoluteString) != nil
    }

    private static func markerRun(for seg: ProseSegment, font: NSFont, ink: NSColor, dark: Bool) -> NSMutableAttributedString? {
        guard seg.leadingMarker != nil || seg.markerSymbol != nil else { return nil }
        let run = NSMutableAttributedString()
        if let marker = seg.leadingMarker {
            let markerFont = marker.first?.isNumber == true ? font.withMonospacedDigits() : font
            run.append(NSAttributedString(string: seg.markerSymbol == nil ? marker : marker + " ",
                                          attributes: [.font: markerFont, .foregroundColor: ink]))
        }
        if let symbol = seg.markerSymbol {
            let attachment = symbolAttachment(name: symbol, font: font, tint: ink, dark: dark)
            let box = NSMutableAttributedString(attachment: attachment)
            box.addAttributes([.font: font, .orbitDropOnCopy: true],
                              range: NSRange(location: 0, length: box.length))
            run.append(box)
        }
        return run
    }

    private static func paperclipAttachment(
        font: NSFont,
        para: NSParagraphStyle,
        tint: NSColor,
        link: URL?,
        quoteBarX: CGFloat?,
        dark: Bool
    ) -> NSAttributedString {
        let symbolFont = NSFont.systemFont(ofSize: max(10, round(font.pointSize * 0.86)), weight: .regular)
        let attachment = symbolAttachment(name: "paperclip", font: symbolFont, tint: tint, dark: dark)
        let clip = NSMutableAttributedString(attachment: attachment)
        clip.append(NSAttributedString(string: "\u{202F}"))   // narrow no-break space keeps clip glued to label
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .paragraphStyle: para,
            .orbitDropOnCopy: true,
        ]
        if let link { attrs[.link] = link }
        if let quoteBarX { attrs[.orbitQuoteBar] = quoteBarX }
        clip.addAttributes(attrs, range: NSRange(location: 0, length: clip.length))
        return clip
    }

    private static func referenceIconAttachment(
        kind: ComposerReferenceKind,
        font: NSFont,
        para: NSParagraphStyle,
        link: URL,
        quoteBarX: CGFloat?,
        dark: Bool
    ) -> NSAttributedString {
        let iconSize = max(11, round(font.pointSize * 0.87 * 2) / 2)
        let attachment = symbolAttachment(name: kind.symbolName, font: font, pointSize: iconSize, tint: .orbitBrand, dark: dark)
        let run = NSMutableAttributedString(attachment: attachment)
        run.append(NSAttributedString(string: "\u{2009}"))
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.orbitBrand,
            .paragraphStyle: para,
            .link: link,
            .orbitDropOnCopy: true,
        ]
        if let quoteBarX { attrs[.orbitQuoteBar] = quoteBarX }
        run.addAttributes(attrs, range: NSRange(location: 0, length: run.length))
        return run
    }

    /// Thread-safe cache of configured SF Symbol `NSImage` glyphs keyed by resolved sRGB color,
    /// point size, and appearance so repeated inline paperclip and checkbox attachments skip
    /// `NSImageSymbolRepProvider` work on the main thread while still creating a fresh
    /// `NSTextAttachment` per range.
    private final class MacSymbolGlyphCache: @unchecked Sendable {
        static let shared = MacSymbolGlyphCache()
        private struct Key: Hashable {
            let name: String
            let pointSizeMilli: Int
            let dark: Bool
            let red: UInt16
            let green: UInt16
            let blue: UInt16
            let alpha: UInt16
        }
        private let lock = NSLock()
        private var cache: [Key: NSImage] = [:]

        func glyph(name: String, pointSize: CGFloat, resolved: NSColor, dark: Bool) -> NSImage? {
            let key: Key?
            if let srgb = resolved.usingColorSpace(.sRGB) {
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                srgb.getRed(&r, green: &g, blue: &b, alpha: &a)
                key = Key(
                    name: name,
                    pointSizeMilli: Int((pointSize * 1000).rounded()),
                    dark: dark,
                    red: UInt16((min(max(r, 0), 1) * 65535).rounded()),
                    green: UInt16((min(max(g, 0), 1) * 65535).rounded()),
                    blue: UInt16((min(max(b, 0), 1) * 65535).rounded()),
                    alpha: UInt16((min(max(a, 0), 1) * 65535).rounded())
                )
            } else {
                key = nil
            }
            if let key {
                lock.lock()
                let hit = cache[key]
                lock.unlock()
                if let hit { return hit }
            }
            let cfg = NSImage.SymbolConfiguration(pointSize: pointSize, weight: .regular)
                .applying(NSImage.SymbolConfiguration(paletteColors: [resolved]))
            guard let glyph = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
                .withSymbolConfiguration(cfg) else { return nil }
            if let key {
                lock.lock()
                if cache.count >= 128 { cache.removeAll(keepingCapacity: true) }
                cache[key] = glyph
                lock.unlock()
            }
            return glyph
        }
    }

    private static func symbolAttachment(name: String, font: NSFont, pointSize: CGFloat? = nil, tint: NSColor, dark: Bool) -> NSTextAttachment {
        let attachment = NSTextAttachment()
        let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        var resolved = tint
        appearance?.performAsCurrentDrawingAppearance {
            resolved = tint.usingColorSpace(.sRGB) ?? tint
        }
        if let glyph = MacSymbolGlyphCache.shared.glyph(
            name: name,
            pointSize: pointSize ?? font.pointSize,
            resolved: resolved,
            dark: dark
        ) {
            attachment.image = glyph
            let y = round((font.capHeight - glyph.size.height) / 2)
            attachment.bounds = CGRect(x: 0, y: y, width: glyph.size.width, height: glyph.size.height)
        }
        return attachment
    }

    private static func chipSpacerAttachment(
        width: CGFloat,
        font: NSFont,
        para: NSParagraphStyle,
        quoteBarX: CGFloat?
    ) -> NSAttributedString {
        let attachment = NSTextAttachment()
        attachment.image = NSImage(size: NSSize(width: width, height: 1))
        attachment.bounds = CGRect(x: 0, y: 0, width: width, height: 1)
        let str = NSMutableAttributedString(attachment: attachment)
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .paragraphStyle: para,
            .orbitChipSpacer: true,
        ]
        if let quoteBarX { attrs[.orbitQuoteBar] = quoteBarX }
        str.addAttributes(attrs, range: NSRange(location: 0, length: str.length))
        return str
    }

    private static func baseFont(for role: ProseRole) -> NSFont {
        switch role {
        case .body:               return .orbitProse
        case .aside:              return .orbitProseAside
        case .label:              return .orbitLabel
        case .bilingual:          return .orbitBilingual
        case .tableCell:          return .orbitProseAside
        case .code:               return .orbitCodeBlock
        case .heading(let level): return .orbitHeading(level, weight: .semibold)
        }
    }

    private static func font(for role: ProseRole, intent: InlinePresentationIntent?) -> NSFont {
        let strong = intent?.contains(.stronglyEmphasized) == true
        let italic = intent?.contains(.emphasized) == true
        let code = intent?.contains(.code) == true

        if code {
            switch role {
            case .heading(let level): return .orbitHeadingInlineCode(level)
            case .bilingual:          return .orbitBilingualInlineCode
            default:                  return strong ? .orbitInlineCodeMedium : .orbitInlineCode
            }
        }
        var f: NSFont
        if strong {
            switch role {
            case .body:               f = .orbitProseStrong
            case .aside:              f = .orbitProseAsideStrong
            case .tableCell:          f = .orbitTableCellStrong
            case .label:              f = .orbitLabelStrong
            case .bilingual:          f = .orbitBilingualStrong
            case .heading(let level): f = .orbitHeading(level, weight: .bold)
            case .code:               f = .orbitInlineCodeMedium
            }
        } else {
            f = baseFont(for: role)
        }
        return italic ? f.withItalic() : f
    }

    private static func lineSpacing(for role: ProseRole) -> CGFloat {
        switch role {
        case .bilingual:  return ProseLayout.bilingualLineSpacing
        case .code:       return 5
        case .heading:    return 2
        case .tableCell:  return ProseLayout.tableLineSpacing
        default:          return ProseLayout.lineSpacing
        }
    }
}

extension SelectableText {
    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var key: Int?
        var measuredKey: Int?
        var measured: [CGFloat: CGSize] = [:]
        var attachments: AttachmentImageStore?
        var app: AppModel?
        /// What the text was built from: a link's title, its file's name, is only there.
        var segments: [ProseSegment] = []
        var opensOverConsole = false
        var opensOverPage = false
        var sessionID: String?
        var openFilePreview: EquatableAction<TextFilePreviewTarget>?
        var openURL: OpenURLAction?
        private var downloading: Set<String> = []

        func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
            let url: URL?
            if let u = link as? URL {
                url = u
            } else if let s = link as? String {
                url = URL(string: s)
            } else {
                url = nil
            }
            guard let url else { return true }
            return handleLinkClick(url, in: textView, at: charIndex)
        }

        func handleLinkClick(_ url: URL, in textView: NSTextView? = nil, at charIndex: Int = 0) -> Bool {
            if url.scheme == MarkdownTail.scheme {
                openURL?(url)
                return true
            }
            if AttachmentLink.isFileReference(url) {
                openFileLink(url, in: textView, at: charIndex)
                return true
            }
            if let place = SettingsFromConversation.place(for: url), let app {
                app.openSettings(at: place)
                return true
            }
            if let route = ReferenceLink.route(url), let app {
                app.openFromConversation(route, overConsole: opensOverConsole, overPage: opensOverPage)
                return true
            }
            if let app, app.openDriveLink(url, overConsole: opensOverConsole) { return true }
            if let app, app.orbitRef(for: url) != nil || app.enrollLinkCode(in: url) != nil || app.isTeamLink(url) {
                _ = app.openOrbitLink(url, overConsole: opensOverConsole, overPage: opensOverPage)
                return true
            }
            if ExternalLink.mayLeaveTheApp(url) {
                openURL?(url)
            }
            return true
        }

        private func openFileLink(_ url: URL, in textView: NSTextView?, at charIndex: Int) {
            let label = Self.linkLabel(in: textView, at: charIndex)
            if let id = AttachmentLink.attachmentID(url) {
                let name = MarkdownFileRef.attachmentTitle(id, in: segments.map(\.text)) ?? label ?? "file"
                if let kind = FilePreviewLogic.previewKind(name: name),
                   app?.macFilePreviewPanelAvailable == true {
                    app?.openMacFilePreview(FilePreviewRequest(
                        key: "attachment:\(id)", name: name, path: nil,
                        source: .attachment(id: id), kind: kind
                    ))
                    return
                }
                downloadAttachment(id, name: name)
                return
            }
            guard let sessionID else { return }
            let path = AttachmentLink.runnerArtifactPath(url, sessionID: sessionID)
                ?? AttachmentLink.checkoutRelativeFilePath(url.absoluteString)
            guard let path else { return }
            let name = AttachmentLink.fileName(inPath: path)
            if let kind = FilePreviewLogic.previewKind(name: name),
               app?.macFilePreviewPanelAvailable == true {
                app?.openMacFilePreview(FilePreviewRequest(
                    key: "artifact:\(path)", name: name, path: path,
                    source: .artifact(sessionID: sessionID, path: path), kind: kind
                ))
                return
            }
            downloadArtifact(path)
        }

        private static func linkLabel(in textView: NSTextView?, at charIndex: Int) -> String? {
            guard let storage = textView?.textStorage, charIndex >= 0, charIndex < storage.length else { return nil }
            var effective = NSRange(location: 0, length: 0)
            guard storage.attribute(.link, at: charIndex, longestEffectiveRange: &effective,
                                    in: NSRange(location: 0, length: storage.length)) != nil else { return nil }
            let clean = MacSelectableTextView.plainText(for: storage.attributedSubstring(from: effective))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? nil : clean
        }

        private func downloadAttachment(_ id: String, name: String) {
            guard let attachments, !downloading.contains(id) else { return }
            downloading.insert(id)
            Task { [weak self] in
                defer { self?.downloading.remove(id) }
                guard let file = await attachments.resolveAttachmentFile(
                    id, name: name, mime: nil, probe: !FilePreviewLogic.hasFileExtension(name)
                ), !file.data.isEmpty else {
                    if let expired = attachments.expiry(id) {
                        if let app = self?.app { app.showToast(app.l10n.expiredLine(expired.expiredAt), tone: .neutral) }
                    } else {
                        if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), tone: .error) }
                    }
                    return
                }
                let fileName = AttachmentLink.fileName(file.name, sniffing: file.data)
                if let preview = TextFilePreview(data: file.data, fileName: fileName, mime: file.mime),
                   let openFilePreview = self?.openFilePreview {
                    openFilePreview(TextFilePreviewTarget(preview: preview, data: file.data, title: fileName))
                } else if !FileHandoff.deliver(file.data, named: fileName, app: self?.app) {
                    if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: fileName, tone: .error) }
                }
            }
        }

        private func downloadArtifact(_ path: String) {
            guard let attachments, let sessionID, !downloading.contains(path) else { return }
            downloading.insert(path)
            Task { [weak self] in
                defer { self?.downloading.remove(path) }
                guard let data = await attachments.artifactData(sessionID: sessionID, path: path),
                      !data.isEmpty else {
                    if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: path, tone: .error) }
                    return
                }
                let name = AttachmentLink.fileName(inPath: path)
                if let preview = TextFilePreview(data: data, fileName: name),
                   let openFilePreview = self?.openFilePreview {
                    openFilePreview(TextFilePreviewTarget(preview: preview, data: data, title: name))
                } else if !FileHandoff.deliver(data, named: name, app: self?.app) {
                    if let app = self?.app { app.showToast(app.l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: name, tone: .error) }
                }
            }
        }
    }
}

private extension ProseInk {
    var nsColor: NSColor {
        switch self {
        case .transcript: return .orbitText1
        case .secondary:  return .secondaryLabelColor
        case .primary:    return .labelColor
        case .bilingual:  return .orbitText3
        case .aside:      return .orbitText2
        }
    }
}
#endif

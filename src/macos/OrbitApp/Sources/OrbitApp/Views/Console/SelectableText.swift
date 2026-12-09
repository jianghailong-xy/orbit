import SwiftUI
import OrbitKit
#if os(iOS)
import UIKit
#endif

// iOS partial-text selection for the transcript. SwiftUI's `.textSelection(.enabled)` is unreliable
// inside the `List` that backs the transcript — the collection view's own recognizers swallow the
// long-press, so on iPhone you often can't start a selection at all, and the copy affordances the
// macOS build reveals on hover never show. `SelectableText` renders a message's prose in a read-only,
// self-sizing `UITextView` instead: long-press brings up the native loupe + handles, so any substring
// can be selected and copied (web parity — a browser lets you drag-select any run of a message). It's
// iOS-only; macOS keeps the plain `Text` (its drag-select already works and NSTableView doesn't fight
// it). See MarkdownView / MessageBubbles for the call sites.

/// The base type role for a selectable prose leaf — picks the concrete `UIFont` on iOS. Mirrors the
/// `Font.orbit*` tokens, which on iOS are semantic text styles, so these track Dynamic Type for free.
/// Cross-platform (the macOS build ignores it and keeps its `Text` chain).
enum ProseRole: Hashable {
    case body          // orbitProse       — assistant / user prose
    case aside         // orbitProseAside  — thinking, tool-card markdown
    case heading(Int)  // orbitHeading     — h1–h4 ramp
    case tableCell     // orbitTableCell
    case code          // orbitMono        — fenced code (no wrap)
}

/// The resolved text colour for a selectable leaf. A small enum rather than a raw `Color` so the iOS
/// path can map to a *dynamic* `UIColor` (baking a converted `Color` would freeze light/dark).
enum ProseInk: Hashable {
    case transcript    // long-form reply ink (web --text-1)
    case secondary     // thinking, blockquotes
    case primary       // user bubble (system label)
}

#if os(iOS)
/// One laid-out paragraph inside a `SelectableText`. A leaf view (a fenced code block, a table cell)
/// is a single segment; a run of Markdown prose is several — headings, paragraphs and list
/// items sharing ONE text view so a long-press can drag a selection straight across them. That
/// sharing is the point: a `UITextView` is a single selection domain, so the old one-view-per-block
/// layout capped a selection at a single block (you couldn't select two paragraphs, or a heading and
/// the paragraph beneath it, in one gesture). See `MarkdownView.proseGroups`.
struct ProseSegment: Hashable {
    var text: String
    var role: ProseRole = .body
    /// Parse `text` as inline Markdown (bold/italic/code/links/strikethrough). Off for fenced code,
    /// which is rendered verbatim.
    var markdown: Bool = false
    /// Tint inline `code` runs, mirroring the web `.md code` chip. Off inside headings (a bar behind a
    /// filename in a big bold heading reads as clutter — matches `inlineMarkdown(codeBackground:)`).
    var codeBackground: Bool = true
    /// A list marker (`•` / `1.`) laid in secondary ink with a hanging indent, so the marker copies
    /// with the item and its wrapped lines align under the text (web's `.md li`).
    var leadingMarker: String? = nil
    /// An SF Symbol drawn in place of `leadingMarker`: a GFM task item's checkbox, which web draws as
    /// a real (disabled) `<input type="checkbox">`. Takes precedence when both are set.
    var markerSymbol: String? = nil
    /// List nesting depth; each level adds a 16pt head indent (web's nested lists).
    var indent: Int = 0
    /// Gap above this paragraph — the inter-block separation (8pt between blocks, 6pt between list
    /// items), baked into the paragraph style so one text view reproduces the old block `VStack` gaps.
    var spacingBefore: CGFloat = 0
}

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
    init(segments: [ProseSegment], ink: ProseInk = .transcript, tail: MarkdownTail? = nil) {
        self.segments = segments
        self.ink = ink
        self.tail = tail
    }

    // Referenced only so the view re-renders (and rebuilds its baked fonts) when the system text size
    // changes — the fonts are snapshotted at build time, not auto-adjusted by the text view.
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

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
        return hasher.finalize()
    }

    func makeUIView(context: Context) -> UITextView {
        // TextKit 1, as the composer's `GrowingTextEditor` opts into and for the same reason: its
        // `sizeThatFits` lays the whole text out and gives the same height every time it is asked.
        // TextKit 2 lays out lazily and estimates the rest, so a tall reply measured differently from
        // one pass to the next — and inside the transcript's self-sizing `List` that never settled:
        // opening the session froze the main thread until the watchdog killed the app.
        let tv = SelectableTextView(usingTextLayoutManager: false)
        tv.isEditable = false
        tv.isSelectable = true
        tv.isScrollEnabled = false            // self-sizes; the transcript List does the scrolling
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.textContainer.maximumNumberOfLines = 0
        tv.textContainer.lineBreakMode = wraps ? .byWordWrapping : .byClipping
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
        tv.attributedText = build()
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
        let color = ink.uiColor
        let result = NSMutableAttributedString()
        for (i, seg) in segments.enumerated() {
            append(seg, into: result, color: color, trailingNewline: i < segments.count - 1)
        }
        if let tail { result.append(tailRun(tail, paragraphOf: result)) }
        return result
    }

    /// `MarkdownTail.text` in UIKit: "  Translated · " and its underlined action, `.caption2` like
    /// `Font.orbitMeta`; clear, and no link, until shown.
    private func tailRun(_ tail: MarkdownTail, paragraphOf text: NSAttributedString) -> NSAttributedString {
        var attributes: [NSAttributedString.Key: Any] = [
            .font: UIFont.preferredFont(forTextStyle: .caption2),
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
        return run
    }

    /// Append one paragraph. `trailingNewline` opens the next segment (the break is styled here so it
    /// belongs to *this* paragraph); the next segment's own `spacingBefore` then adds the block gap.
    private func append(_ seg: ProseSegment, into result: NSMutableAttributedString,
                        color: UIColor, trailingNewline: Bool) {
        let base = baseFont(for: seg.role)
        let para = NSMutableParagraphStyle()
        para.lineSpacing = (seg.role == .code) ? 2 : ProseLayout.lineSpacing
        para.paragraphSpacingBefore = seg.spacingBefore
        if seg.role == .code { para.lineBreakMode = .byClipping }

        // List nesting: every line hangs at `indent × 16`; a marker hangs further so wrapped lines
        // align under the item's text rather than under its bullet.
        let indentBase = CGFloat(seg.indent) * 16
        para.firstLineHeadIndent = indentBase
        para.headIndent = indentBase

        if let markerRun = markerRun(for: seg, font: base) {
            let markerWidth = ceil(markerRun.size().width)
            para.headIndent = indentBase + markerWidth
            para.tabStops = [NSTextTab(textAlignment: .left, location: indentBase + markerWidth, options: [:])]
            para.defaultTabInterval = markerWidth
            markerRun.addAttribute(.paragraphStyle, value: para,
                                   range: NSRange(location: 0, length: markerRun.length))
            result.append(markerRun)
        }

        // A Markdown segment's bare URLs are already `.link` runs by here (see `inlineMarkdownAttributed`),
        // so a pasted link is tappable: a selectable, non-editable UITextView opens `.link` runs on tap
        // and each is tinted here, on its own run (`linkTextAttributes` is empty so a tail's stays grey).
        let source = seg.markdown ? inlineMarkdownAttributed(seg.text) : AttributedString(seg.text)
        var previousLink: URL?
        for run in source.runs {
            // Soft breaks inside a paragraph become LINE SEPARATORs so they wrap without picking up
            // paragraph spacing — only the real block break (the styled `\n` below) gets the gap.
            // `SelectableTextView.copy` restores them to `\n` so pasted prose keeps normal newlines.
            let piece = String(source[run.range].characters).replacingOccurrences(of: "\n", with: "\u{2028}")
            let intent = run.inlinePresentationIntent
            var font = base
            var traits: UIFontDescriptor.SymbolicTraits = []
            if intent?.contains(.stronglyEmphasized) == true { traits.insert(.traitBold) }
            if intent?.contains(.emphasized) == true { traits.insert(.traitItalic) }
            if intent?.contains(.code) == true { font = monoFont(matching: base) }
            if !traits.isEmpty { font = font.withTraits(traits) }

            var attrs: [NSAttributedString.Key: Any] = [
                .font: font, .foregroundColor: color, .paragraphStyle: para,
            ]
            if intent?.contains(.code) == true, seg.codeBackground {
                attrs[.backgroundColor] = UIColor.secondaryLabel.withAlphaComponent(0.08)
            }
            if intent?.contains(.strikethrough) == true {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let link = run.link {
                if AttachmentLink.isFileReference(link) {
                    // A source or attachment link is a file affordance, not a web link. Paragraphs
                    // promote these into full cards; lists, headings and table cells stay in this
                    // selectable text view, so keep their compact paperclip treatment here too.
                    if link != previousLink { result.append(paperclip(font: font, para: para)) }
                    attrs[.foregroundColor] = ProseInk.secondary.uiColor
                    let servesAttachment = AttachmentLink.attachmentID(link) != nil
                    let servesArtifact: Bool
                    if let sessionID = sessionPreview?.sessionID,
                       AttachmentLink.runnerArtifactPath(link, sessionID: sessionID) != nil {
                        servesArtifact = true
                    } else {
                        servesArtifact = false
                    }
                    if servesAttachment || servesArtifact {
                        attrs[.link] = link
                        attrs[.foregroundColor] = UIColor.tintColor
                    }
                } else if ReferenceLink.isInert(link) || ExternalLink.isDead(link) {
                    // A project or task list this app has no screen for, or a link that may not
                    // leave the app: its words read as prose.
                } else {
                    attrs[.link] = link
                    attrs[.foregroundColor] = UIColor.tintColor
                }
            }
            previousLink = run.link
            result.append(NSAttributedString(string: piece, attributes: attrs))
        }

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
        let run = NSMutableAttributedString()
        if let marker = seg.leadingMarker {
            run.append(NSAttributedString(string: seg.markerSymbol == nil ? marker : marker + " ",
                                          attributes: [.foregroundColor: ProseInk.secondary.uiColor]))
        }
        if let symbol = seg.markerSymbol {
            let attachment = NSTextAttachment()
            if let glyph = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(font: font))?
                .withTintColor(ProseInk.secondary.uiColor, renderingMode: .alwaysOriginal) {
                attachment.image = glyph
                attachment.bounds = CGRect(x: 0, y: font.descender, width: glyph.size.width, height: glyph.size.height)
            }
            run.append(NSAttributedString(attachment: attachment))
        }
        run.append(NSAttributedString(string: "\t"))
        run.addAttributes([.font: font], range: NSRange(location: 0, length: run.length))
        return run
    }

    /// The paperclip that opens an unreachable file link, sized to the surrounding type and sitting
    /// on the baseline (a symbol image otherwise lays out from its own origin and rides high).
    private func paperclip(font: UIFont, para: NSParagraphStyle) -> NSAttributedString {
        let attachment = NSTextAttachment()
        if let glyph = UIImage(systemName: "paperclip", withConfiguration: UIImage.SymbolConfiguration(font: font))?
            .withTintColor(ProseInk.secondary.uiColor, renderingMode: .alwaysOriginal) {
            attachment.image = glyph
            attachment.bounds = CGRect(x: 0, y: font.descender, width: glyph.size.width, height: glyph.size.height)
        }
        let clip = NSMutableAttributedString(attachment: attachment)
        clip.append(NSAttributedString(string: "\u{2009}"))   // thin space between clip and label
        clip.addAttributes([.font: font, .paragraphStyle: para],
                           range: NSRange(location: 0, length: clip.length))
        return clip
    }

    private func baseFont(for role: ProseRole) -> UIFont {
        switch role {
        case .body:      return .preferredFont(forTextStyle: .body)
        case .aside:     return .preferredFont(forTextStyle: .callout)
        case .tableCell: return .preferredFont(forTextStyle: .subheadline)
        case .code:      return monoFont(matching: .preferredFont(forTextStyle: .footnote))
        case .heading(let level):
            // Mirror `Font.orbitHeading(_:)` + the call site's `.bold()`.
            let style: UIFont.TextStyle = level == 1 ? .title2 : (level == 2 ? .title3 : .headline)
            return UIFont.preferredFont(forTextStyle: style).withTraits(.traitBold)
        }
    }

    private func monoFont(matching f: UIFont) -> UIFont {
        UIFont.monospacedSystemFont(ofSize: f.pointSize, weight: .regular)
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

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                      defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content else { return defaultAction }
            if url.scheme == MarkdownTail.scheme {
                return UIAction(title: "Open") { [weak self] _ in self?.openTail?(url) }
            }
            if let route = ReferenceLink.route(url) {
                return UIAction(title: "Open") { [weak self] _ in
                    guard let self else { return }
                    self.app?.openFromConversation(route, overConsole: self.opensOverConsole,
                                                   overPage: self.opensOverPage)
                }
            }
            // Everything else this app can open — a project reference, whose page is not a `Route`,
            // a page URL of this deployment written as a markdown link, and an `/enroll?code=…` link,
            // which raises the approve sheet — goes through the app's own link door, the same one a
            // card's tap uses. Left to the system, a link to this deployment opens Safari: iOS never
            // hands an app its own universal link back.
            if app?.orbitRef(for: url) != nil || app?.enrollLinkCode(in: url) != nil {
                return UIAction(title: "Open") { [weak self] _ in
                    guard let self else { return }
                    _ = self.app?.openOrbitLink(url, overConsole: self.opensOverConsole,
                                                overPage: self.opensOverPage)
                }
            }
            if let id = AttachmentLink.attachmentID(url) {
                let label = Self.linkLabel(in: textView, range: textItem.range)
                return UIAction(title: "Download") { [weak self, weak textView] _ in
                    self?.download(id, label: label, from: textView)
                }
            }
            if let sessionID, let path = AttachmentLink.runnerArtifactPath(url, sessionID: sessionID) {
                return UIAction(title: "Download") { [weak self] _ in
                    self?.downloadArtifact(path)
                }
            }
            return ExternalLink.mayLeaveTheApp(url) ? defaultAction : nil
        }

        private static func linkLabel(in textView: UITextView, range: NSRange) -> String? {
            guard range.location != NSNotFound,
                  range.location + range.length <= textView.attributedText.length else { return nil }
            let raw = textView.attributedText.attributedSubstring(from: range).string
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
                    self?.app?.showToast("Couldn't download that file", tone: .error)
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

        private func download(_ id: String, label: String?, from view: UIView?) {
            guard let attachments, !downloading.contains(id) else { return }
            downloading.insert(id)
            Task { [weak self] in
                defer { self?.downloading.remove(id) }
                // Say so rather than leaving the tap looking dead — the very complaint this handler
                // exists to answer (offline, or an attachment the server no longer holds).
                guard let data = await attachments.data(for: id), !data.isEmpty else {
                    if let expired = attachments.expiry(id) {
                        self?.app?.showToast(EvidenceFiles.expiredLine(expired.expiredAt), tone: .neutral)
                    } else {
                        self?.app?.showToast("Couldn't download that file", tone: .error)
                    }
                    return
                }
                if let label,
                   let preview = TextFilePreview(data: data, fileName: label),
                   let openFilePreview = self?.openFilePreview {
                    openFilePreview(TextFilePreviewTarget(preview: preview, data: data, title: label))
                    return
                }
                guard let file = Self.writeToTemp(data, id: id) else {
                    self?.app?.showToast("Couldn't download that file", tone: .error)
                    return
                }
                Self.share(file, from: view)
            }
        }

        /// The bytes as a file the share sheet can hand to Files / Photos / another app, named so the
        /// saved copy keeps a usable extension (the API serves attachments unnamed).
        private static func writeToTemp(_ data: Data, id: String) -> URL? {
            let file = FileManager.default.temporaryDirectory
                .appendingPathComponent(AttachmentLink.suggestedFileName(id: id, data: data))
            do {
                try data.write(to: file, options: .atomic)
                return file
            } catch {
                return nil
            }
        }

        /// Presented from the text view's own view controller so it works from any transcript row,
        /// and from the topmost sheet above it (a transcript inside a presented sheet).
        private static func share(_ file: URL, from view: UIView?) {
            guard let view else { return }
            var responder: UIResponder? = view
            while let next = responder, !(next is UIViewController) { responder = next.next }
            guard var host = responder as? UIViewController else { return }
            while let presented = host.presentedViewController { host = presented }

            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = view          // iPad anchor
            sheet.popoverPresentationController?.sourceRect =
                CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
            host.present(sheet, animated: true)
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
        guard let copied = UIPasteboard.general.string else { return }
        let clean = copied
            .replacingOccurrences(of: "\u{2028}", with: "\n")
            .replacingOccurrences(of: "\u{FFFC}\u{2009}", with: "")
            .replacingOccurrences(of: "\u{FFFC}\t", with: "")
        if clean != copied { UIPasteboard.general.string = clean }
    }
}

private extension ProseInk {
    var uiColor: UIColor {
        switch self {
        case .transcript: return .transcriptInk
        case .secondary:  return .secondaryLabel
        case .primary:    return .label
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
}

private extension UIFont {
    func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        let merged = fontDescriptor.symbolicTraits.union(traits)
        guard let descriptor = fontDescriptor.withSymbolicTraits(merged) else { return self }
        return UIFont(descriptor: descriptor, size: 0)   // 0 keeps the descriptor's point size
    }
}
#endif

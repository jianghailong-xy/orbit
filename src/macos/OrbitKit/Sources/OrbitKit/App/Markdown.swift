import Foundation
import Markdown

// Block-level Markdown model for the transcript renderer. We parse with apple/swift-markdown
// (a spec-compliant CommonMark + GFM parser, cmark-gfm under the hood) and fold its AST into a
// small set of structural blocks the SwiftUI layer renders natively. Inline spans within a block
// (bold/italic/code/links) stay AttributedString's job: each block carries its inline-Markdown
// *source* string, reconstructed from the AST so SwiftUI's inline parser can re-interpret it.
// Mirrors the web Transcript's `.md` renderer (react-markdown + remark-gfm), tables included.

public struct MarkdownListItem: Equatable, Sendable {
    public var indent: Int      // nesting depth, 0 = outermost
    public var ordered: Bool
    public var number: Int?     // source number for ordered items (nil for bullets)
    public var text: String     // inline-Markdown source of the item
    /// GFM task item: nil = an ordinary item, false = `- [ ]`, true = `- [x]`. The parser eats the
    /// box marker, so without this an unchecked item is indistinguishable from a checked one — the
    /// state web draws as an `<input type="checkbox" disabled>`.
    public var checkbox: Bool?
    /// True for a 2nd+ continuation paragraph inside the same loose list item (rendered indented
    /// under the item's text without a bullet or number of its own).
    public var continuation: Bool

    public init(indent: Int, ordered: Bool, number: Int?, text: String, checkbox: Bool? = nil, continuation: Bool = false) {
        self.indent = indent
        self.ordered = ordered
        self.number = number
        self.text = text
        self.checkbox = checkbox
        self.continuation = continuation
    }
}

/// A GFM table: a header row, zero or more body rows, and a per-column alignment. Cell strings are
/// inline-Markdown source (so a cell can hold bold/links/emoji), rendered by the view layer.
public struct MarkdownTable: Equatable, Sendable {
    public enum Alignment: Equatable, Sendable { case none, left, center, right }
    public var headers: [String]
    public var rows: [[String]]
    public var alignments: [Alignment]   // one per column, count == headers.count

    public init(headers: [String], rows: [[String]], alignments: [Alignment]) {
        self.headers = headers
        self.rows = rows
        self.alignments = alignments
    }
}

public enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, text: String)   // text = inline-Markdown source
    case paragraph(text: String)             // soft newlines preserved
    case list(items: [MarkdownListItem])
    case code(language: String?, code: String)
    case quote(text: String)
    case table(MarkdownTable)
    case image(source: String, alt: String)   // source is usually `orbit-attachment:<id>`; alt text
    case rule
}

/// Parse a Markdown string into renderable blocks via swift-markdown's GFM parser.
public func parseMarkdownBlocks(_ source: String) -> [MarkdownBlock] {
    let document = Document(parsing: mendCjkMarkdown(source))
    return document.children.flatMap(blocks(from:))
}

/// A *streaming* Markdown string in the parts it is drawn in, in order. Together they are the source
/// exactly, so they render adjacently with no gap or dropped character.
public struct StreamingMarkdownParts: Equatable {
    /// Completed blocks, safe to render as Markdown now.
    public let stable: Substring
    /// The block still growing, kept as plain text until it completes.
    public let tail: Substring
    /// A code fence or a table still being written, drawn as the block it already is: Markdown reads
    /// either as running to the end of the text. Drawn as prose until it completed, the whole block
    /// changed font and height at once and the transcript jumped.
    public let open: Substring
    /// What looks like a table's first line, while the `|---|` line that decides it is on its way, or
    /// the bar a table's next row starts with, which Markdown reads as a paragraph below the table.
    /// Not drawn: it would show its bars for a moment.
    public let undecided: Substring
}

/// Split a *streaming* Markdown string (see `StreamingMarkdownParts`). A block completes at a blank
/// line, and a fence at its closing line, so everything up to the last of those is `stable`. See
/// `StreamingProse` (the streaming counterpart of `MarkdownView`).
public func splitStreamingMarkdown(_ source: String) -> StreamingMarkdownParts {
    var fence: (marker: FenceMarker, start: String.Index)?
    var header: String.Index?             // a line that may be a table's first, or its next row's bar
    var table: String.Index?              // the first line of the table being written
    var cut = source.startIndex           // end of the last completed block
    var lineStart = source.startIndex
    while lineStart < source.endIndex {
        let lineEnd = source[lineStart...].firstIndex(of: "\n") ?? source.endIndex
        let line = source[lineStart..<lineEnd]
        let ended = lineEnd < source.endIndex
        let afterLine = ended ? source.index(after: lineEnd) : source.endIndex
        if let open = fence {
            if let marker = FenceMarker(line), marker.closes(open.marker) {
                fence = nil
                cut = afterLine
            }
        } else if let marker = FenceMarker(line), marker.opens {
            if table != nil { cut = lineStart }   // a fence ends the table above it
            (header, table) = (nil, nil)
            fence = (marker, lineStart)
        } else if isBlankLine(line), ended || header == nil {
            // A top-level blank line closes the block(s) before it: everything up to and including
            // this line's trailing newline is stable.
            cut = afterLine
            (header, table) = (nil, nil)
        } else if table == nil {
            if let first = header, isTableDelimiter(line, ended: ended) {
                if ended { (header, table) = (nil, first) }
            } else {
                header = isTableRow(line) ? lineStart : nil
            }
        } else if !ended, line.allSatisfy({ "| \t".contains($0) }) {
            header = lineStart
        }
        lineStart = afterLine
    }
    // Four columns in (a fence in a nested list item), the fence read on its own is an indented code
    // block with its marks showing: it stays plain until it closes.
    if let open = fence, open.marker.indent >= 4 { fence = nil }
    let undecided = header ?? source.endIndex
    let open = fence?.start ?? table ?? undecided
    return StreamingMarkdownParts(stable: source[..<cut], tail: source[cut..<open],
                                  open: source[open..<undecided], undecided: source[undecided...])
}

/// A line written as a table's row, with its leading bar. A table written without them is left to
/// complete like any other block: its first line reads as prose.
private func isTableRow(_ line: Substring) -> Bool {
    line.prefix { $0 == " " }.count < 4 && line.first { $0 != " " } == "|"
}

/// The line under a table's first (`|---|:-:|`), or, while it is still being written, the start of one.
private func isTableDelimiter(_ line: Substring, ended: Bool) -> Bool {
    line.allSatisfy { "|:- \t\r".contains($0) } && (!ended || line.contains("-"))
}

private func isBlankLine(_ line: Substring) -> Bool {
    line.allSatisfy { $0 == " " || $0 == "\t" }
}

/// A line that starts with three or more backticks or tildes.
private struct FenceMarker {
    let mark: Character
    let length: Int
    let indent: Int
    /// What follows the marks: the language on an opening line, nothing on a closing one.
    let info: Substring

    init?(_ line: Substring) {
        let body = line.drop { $0 == " " || $0 == "\t" }
        guard let mark = body.first, mark == "`" || mark == "~" else { return nil }
        let info = body.drop { $0 == mark }
        self.mark = mark
        self.info = info
        length = body.count - info.count
        indent = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        guard length >= 3 else { return nil }
    }

    /// Backticks followed by another backtick on the line are inline code, not a fence.
    var opens: Bool { mark == "~" || !info.contains("`") }

    func closes(_ opening: FenceMarker) -> Bool {
        mark == opening.mark && length >= opening.length && info.allSatisfy(\.isWhitespace)
    }
}

// MARK: - AST → block mapping

/// Most block markup maps to a single block; paragraphs and lists fan out when they embed images
/// (see `paragraphBlocks` and `listBlocks`), because inline Markdown drops images to their alt text.
private func blocks(from markup: Markup) -> [MarkdownBlock] {
    if let paragraph = markup as? Paragraph {
        return paragraphBlocks(paragraph)
    }
    if let list = markup as? ListItemContainer {
        return listBlocks(list)
    }
    return block(from: markup).map { [$0] } ?? []
}

private func block(from markup: Markup) -> MarkdownBlock? {
    switch markup {
    case let heading as Heading:
        return .heading(level: heading.level, text: inlineText(of: heading))

    case let code as CodeBlock:
        let language = code.language.flatMap { $0.isEmpty ? nil : $0 }
        return .code(language: language, code: trimTrailingNewline(code.code))

    case let quote as BlockQuote:
        return .quote(text: quoteText(of: quote))

    case is ThematicBreak:
        return .rule

    case let table as Table:
        return .table(makeTable(table))

    default:
        // HTML blocks, directives, etc. — fall back to their formatted source as a paragraph.
        let text = trimTrailingNewline(markup.format())
        return text.isEmpty ? nil : .paragraph(text: text)
    }
}

/// A paragraph becomes a single `.paragraph` — unless it embeds images. The runner rewrites an
/// uploaded attachment to `![alt](orbit-attachment:<id>)` and models emit screenshots the same way,
/// but the view's inline parser (`AttributedString(markdown:)`) drops images entirely, so they'd never
/// show. Split the paragraph instead: each maximal run of non-image inlines stays a `.paragraph`, and
/// each image becomes its own `.image` block the view layer fetches + displays. Mirrors web's
/// react-markdown, where `img` is a first-class node.
private func paragraphBlocks(_ paragraph: Paragraph) -> [MarkdownBlock] {
    let inlines = paragraph.children.compactMap { $0 as? InlineMarkup }
    guard inlines.contains(where: { $0 is Image }) else {
        return [.paragraph(text: inlineText(of: paragraph))]
    }
    var result: [MarkdownBlock] = []
    var run: [InlineMarkup] = []   // non-image inlines awaiting a flush into a paragraph block
    func flushText() {
        let text = inlineText(of: Paragraph(run))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { result.append(.paragraph(text: text)) }
        run.removeAll()
    }
    for inline in inlines {
        if let image = inline as? Image {
            flushText()
            if let source = image.source, !source.isEmpty {
                result.append(.image(source: source, alt: image.plainText))
            }
        } else {
            run.append(inline)
        }
    }
    flushText()
    return result
}

/// A table cell's content as `.paragraph`/`.image` blocks. A cell is carried as inline source and
/// drawn by the inline parser, which drops images, so a reply that put its screenshots in a table
/// (`| 3 | ![Flywheel](orbit-attachment:…) | … |`) showed empty cells. A cell holding an image is
/// split the way a paragraph is; any other cell stays one `.paragraph` of its source, unparsed, so
/// a cell like `1.` or `- x` never turns into a list.
public func tableCellBlocks(_ cell: String) -> [MarkdownBlock] {
    guard cell.contains("![") else { return [.paragraph(text: cell)] }
    let document = Document(parsing: cell)
    guard document.childCount == 1, let paragraph = document.child(at: 0) as? Paragraph else {
        return [.paragraph(text: cell)]
    }
    return paragraphBlocks(paragraph)
}

/// Whether a table cell links a file: an upload, a path on the runner's disk or in the checkout, or a drive entry.
/// Such a cell is drawn by `SelectableText`, whose link handler can open the file; the rest stay plain `Text`.
public func tableCellLinksFile(_ cell: String) -> Bool {
    guard cell.contains("](") else { return false }
    return !MarkdownFileRef.matches(in: cell).isEmpty || !DriveLogic.linkMatches(in: cell).isEmpty
}

/// Whether a table cell links an Orbit object (`orbit-task:`, `orbit-session:`, …). `SelectableText` draws that link's icon
/// and the room beside it, as it does in a paragraph; a plain `Text` has neither.
public func tableCellLinksReference(_ cell: String) -> Bool {
    cell.range(of: #"\]\(orbit-(session|task|project|list|workspace|machine):"#, options: .regularExpression) != nil
}

/// Flatten a (possibly nested) list into `.list` blocks, splitting out any embedded images as
/// standalone `.image` blocks so they render as pictures rather than falling back to alt-text
/// filenames in `AttributedString(markdown:)`. A list with no images produces one `.list(items:)`.
private func listBlocks(_ list: ListItemContainer) -> [MarkdownBlock] {
    var result: [MarkdownBlock] = []
    var pending: [MarkdownListItem] = []
    func flushPending() {
        if !pending.isEmpty {
            result.append(.list(items: pending))
            pending.removeAll()
        }
    }
    func walk(_ container: ListItemContainer, depth: Int) {
        let ordered = container is OrderedList
        var number: Int? = (container as? OrderedList).map { Int($0.startIndex) }
        for item in container.listItems {
            var assignedText = false
            var sublists: [ListItemContainer] = []
            var trailingBlocks: [MarkdownBlock] = []
            let checkbox = item.checkbox.map { $0 == .checked }

            for child in item.children {
                if let sublist = child as? ListItemContainer {
                    sublists.append(sublist)
                } else if let paragraph = child as? Paragraph {
                    let parts = paragraphBlocks(paragraph)
                    if !assignedText {
                        assignedText = true
                        if case .paragraph(let text)? = parts.first {
                            pending.append(MarkdownListItem(indent: depth, ordered: ordered, number: number,
                                                            text: text, checkbox: checkbox))
                            trailingBlocks.append(contentsOf: parts.dropFirst())
                        } else {
                            trailingBlocks.append(contentsOf: parts)
                        }
                    } else {
                        for part in parts {
                            if case .paragraph(let text) = part, trailingBlocks.isEmpty {
                                pending.append(MarkdownListItem(indent: depth, ordered: ordered, number: nil,
                                                                text: text, checkbox: nil, continuation: true))
                            } else {
                                trailingBlocks.append(part)
                            }
                        }
                    }
                } else {
                    if !assignedText {
                        let text = trimTrailingNewline(child.format())
                        pending.append(MarkdownListItem(indent: depth, ordered: ordered, number: number,
                                                        text: text, checkbox: checkbox))
                        assignedText = true
                    } else {
                        trailingBlocks.append(contentsOf: blocks(from: child))
                    }
                }
            }
            if !assignedText {
                pending.append(MarkdownListItem(indent: depth, ordered: ordered, number: number,
                                                text: "", checkbox: checkbox))
            }
            if let n = number { number = n + 1 }
            if !trailingBlocks.isEmpty {
                flushPending()
                result.append(contentsOf: trailingBlocks)
            }
            for sublist in sublists { walk(sublist, depth: depth + 1) }
        }
    }
    walk(list, depth: 0)
    flushPending()
    return result
}

private func makeTable(_ table: Table) -> MarkdownTable {
    let headers = Array(table.head.cells.map(inlineText(of:)))
    let rows = Array(table.body.rows.map { row in Array(row.cells.map(inlineText(of:))) })
    let raw = table.columnAlignments
    let alignments: [MarkdownTable.Alignment] = headers.indices.map { i -> MarkdownTable.Alignment in
        let column: Table.ColumnAlignment? = i < raw.count ? raw[i] : nil
        switch column {
        case .some(.left):   return .left
        case .some(.center): return .center
        case .some(.right):  return .right
        case .none:          return .none
        }
    }
    return MarkdownTable(headers: headers, rows: rows, alignments: alignments)
}

// MARK: - Inline reconstruction

/// Reconstruct a block's inline-Markdown source from its inline children. The children are
/// re-parented into a fresh root paragraph before formatting: swift-markdown's formatter is
/// context-sensitive (a child formatted in place re-applies its block ancestors' decoration —
/// list indentation, blockquote `>` prefixes), and detaching strips that so we get just the
/// inline source. Round-trip-correct and multibyte-safe; soft breaks stay as `\n`.
private func inlineText(of markup: Markup) -> String {
    let inlines = markup.children.compactMap { $0 as? InlineMarkup }
    // swift-markdown's formatter omits Link.title. For uploaded files that title is the
    // original filename, so preserve it before the renderer decides between a picture and a file.
    var text = ""
    var run: [InlineMarkup] = []
    func flush() {
        text += trimTrailingNewline(Paragraph(run).format())
        run.removeAll()
    }
    for inline in inlines {
        if let link = inline as? Link, let destination = link.destination,
           AttachmentLink.attachmentID(source: destination) != nil, let title = link.title {
            flush()
            let escaped = title.replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            text += "[\(inlineText(of: link))](\(destination) \"\(escaped)\")"
        } else {
            run.append(inline)
        }
    }
    flush()
    return text
}

/// A blockquote's inline source: each child paragraph's inline text, joined by newlines.
private func quoteText(of quote: BlockQuote) -> String {
    quote.children.map { child in
        (child as? Paragraph).map(inlineText(of:)) ?? trimTrailingNewline(child.format())
    }.joined(separator: "\n")
}

private func trimTrailingNewline(_ s: String) -> String {
    s.hasSuffix("\n") ? String(s.dropLast()) : s
}

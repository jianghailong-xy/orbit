#if os(macOS)
import AppKit
import SwiftUI
import OrbitKit

/// The chips a message's prose draws behind some of its words, as the web does (board docs/mocks/macos-web-alignment,
/// session rows "Inline code" and "Orbit links"):
/// - inline `code` on a `--bg-sunken` (light) / 6% white (dark) chip with a 1pt border and 4pt corners (`.md code`);
/// - a link to an Orbit object (`orbit-task:`, `orbit-project:`, …) as brand text after its kind's icon, with no pill
///   (`.md-reference`);
/// - an inline source-file reference (`[release.yml](...)`) as a compact paperclip chip on the baseline (`.chat-file`).
///
/// SwiftUI can neither pad nor round a run's background, so the runs are marked (`ProseChip`) and a text renderer
/// (`ProseChipUnderlay`, macOS 15) draws each marked run's chip under the words (`Text.proseChipped()`). Leading room
/// comes from kerning the character before the run — or an empty inline spacer when the chip starts the text so the
/// box never overhangs `x < 0` or crowds a list bullet — and trailing room from kerning the run's last character.
/// Before macOS 15 the code keeps the flat tint it had.
enum ProseChips {
    /// The schemes of an Orbit object's link (web `ORBIT_REFERENCE_RE`).
    static let referenceSchemes: Set<String> = [
        "orbit-list", "orbit-task", "orbit-session", "orbit-project", "orbit-workspace", "orbit-machine",
    ]

    static func isReference(_ url: URL) -> Bool {
        ComposerReferenceKind.from(url: url) != nil
    }

    /// The prose as one `Text`, its code (when `codeChips`) marked as chips and its Orbit links prefixed by their kind's icon.
    static func text(_ source: AttributedString, codeChips: Bool) -> Text {
        render(source, codeChips: codeChips).text
    }

    /// The prose plus whether any run actually carries a chip, so `proseChipped(active:)` skips
    /// duplicating plain paragraphs into a second `TextRenderer` pass.
    static func render(
        _ source: AttributedString,
        codeChips: Bool,
        codeFont: Font = .orbitInlineCode,
        boldCodeFont: Font = .orbitInlineCodeMedium,
        fileFont: Font = .orbitFileChip,
        fileRanges: [Range<AttributedString.Index>] = [],
        muted: Bool = false
    ) -> (text: Text, hasChips: Bool) {
        enum ItemKind {
            case chip(ProseChipKind)
            case reference(ComposerReferenceKind)
        }
        var attributed = source
        var items: [(range: Range<AttributedString.Index>, kind: ItemKind)] = []
        for range in fileRanges where !range.isEmpty {
            items.append((range, .chip(.file)))
        }
        var lastRefURL: URL?
        for run in attributed.runs {
            if fileRanges.contains(where: { $0.overlaps(run.range) }) {
                lastRefURL = nil
                continue
            }
            if codeChips, run.inlinePresentationIntent?.contains(.code) == true {
                lastRefURL = nil
                items.append((run.range, .chip(.code)))
            } else if let url = run.link, let refKind = ComposerReferenceKind.from(url: url) {
                if lastRefURL == url, let lastIdx = items.indices.last,
                   case .reference = items[lastIdx].kind,
                   items[lastIdx].range.upperBound == run.range.lowerBound {
                    items[lastIdx].range = items[lastIdx].range.lowerBound..<run.range.upperBound
                } else {
                    items.append((run.range, .reference(refKind)))
                    lastRefURL = url
                }
            } else {
                lastRefURL = nil
            }
        }
        guard !items.isEmpty else { return (Text(attributed), false) }
        let hasChips: Bool
        if #available(macOS 15, *) {
            hasChips = items.contains { if case .chip = $0.kind { return true }; return false }
        } else {
            hasChips = false
        }
        items.sort { $0.range.lowerBound < $1.range.lowerBound }
        if hasChips {
            for item in items {
                guard case .chip(let chipKind) = item.kind else { continue }
                let pad = chipKind.padding
                let gap = ProseChipKind.outerGap
                if chipKind == .code {
                    let wasBold = attributed[item.range].inlinePresentationIntent?.contains(.stronglyEmphasized) == true
                    if wasBold {
                        attributed[item.range].inlinePresentationIntent?.remove(.stronglyEmphasized)
                        attributed[item.range].swiftUI.font = boldCodeFont
                    } else {
                        attributed[item.range].swiftUI.font = codeFont
                    }
                }
                // Room for the chip's padding plus a small outer breathing gap so chip borders never
                // touch adjacent punctuation like `(` or `)`. A chip at `startIndex` gets an inline
                // leading spacer below instead of overhanging past `x = 0`.
                if item.range.lowerBound > attributed.startIndex {
                    let before = attributed.characters.index(before: item.range.lowerBound)
                    let existing = attributed[before..<item.range.lowerBound].swiftUI.kern ?? 0
                    attributed[before..<item.range.lowerBound].swiftUI.kern = existing + pad + gap
                }
                let last = attributed.characters.index(before: item.range.upperBound)
                let existingLast = attributed[last..<item.range.upperBound].swiftUI.kern ?? 0
                attributed[last..<item.range.upperBound].swiftUI.kern = existingLast + pad + gap
            }
        } else if codeChips {
            attributed = tinted(attributed, codeChips: true)
        }
        var text = Text(verbatim: "")
        var cursor = attributed.startIndex
        var chipID = 0
        for item in items {
            if cursor < item.range.lowerBound {
                text = text + Text(AttributedString(attributed[cursor..<item.range.lowerBound]))
            }
            switch item.kind {
            case .reference(let refKind):
                var label = AttributedString(attributed[item.range])
                label.swiftUI.foregroundColor = OrbitTokens.Palette.brand
                let refText = Text(Image(systemName: refKind.symbolName))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.brand)
                    + Text(verbatim: "\u{2009}")
                    + Text(label)
                text = text + refText
            case .chip(let chipKind):
                if #available(macOS 15, *) {
                    if item.range.lowerBound == attributed.startIndex {
                        // Reserve leading room inside the text frame so the chip's left border starts at x = 0.
                        let pad = chipKind.padding
                        text = text + Text(Image(size: CGSize(width: pad, height: 1)) { _ in })
                    }
                    switch chipKind {
                    case .file:
                        var label = AttributedString(attributed[item.range])
                        label.inlinePresentationIntent = nil
                        label.swiftUI.font = fileFont
                        let fileText = Text(Image(systemName: "paperclip"))
                            .font(fileFont)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            + Text(verbatim: "\u{2009}")
                            + Text(label)
                        text = text + fileText.customAttribute(ProseChip(id: chipID, kind: .file, muted: muted))
                    case .code:
                        text = text + Text(AttributedString(attributed[item.range]))
                            .customAttribute(ProseChip(id: chipID, kind: .code, muted: muted))
                    }
                    chipID += 1
                } else {
                    text = text + Text(AttributedString(attributed[item.range]))
                }
            }
            cursor = item.range.upperBound
        }
        if cursor < attributed.endIndex {
            text = text + Text(AttributedString(attributed[cursor..<attributed.endIndex]))
        }
        return (text, hasChips)
    }

    /// Before macOS 15: code keeps a flat tint, the most a run's background can be.
    private static func tinted(_ source: AttributedString, codeChips: Bool) -> AttributedString {
        guard codeChips else { return source }
        var attributed = source
        let ranges = attributed.runs.filter { $0.inlinePresentationIntent?.contains(.code) == true }.map(\.range)
        for range in ranges { attributed[range].backgroundColor = Color.secondary.opacity(0.08) }
        return attributed
    }
}

enum ProseChipKind: Hashable {
    case code, file

    /// Web's dark-mode `.md code` override (`index.css`): a faint light wash + subtle border rather than dark sunken.
    private static let codeFill = Color(
        light: Color(red: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255),
        dark: Color.white.opacity(0.06)
    )
    private static let codeRing = Color(
        light: Color(red: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255),
        dark: Color(red: 0x34 / 255, green: 0x34 / 255, blue: 0x37 / 255)
    )
    private static let fileFill = Color(
        light: Color.white,
        dark: Color.white.opacity(0.05)
    )
    private static let fileRing = Color(
        light: Color(red: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255),
        dark: Color(red: 0x3C / 255, green: 0x3C / 255, blue: 0x40 / 255)
    )

    /// Breathing room outside each side of the chip border so borders never touch `(` or `)`.
    static let outerGap: CGFloat = 1.5

    /// Horizontal space each side of the chip's words: web `.md code` uses 5px padding, `.chat-file` 5px.
    var padding: CGFloat {
        switch self {
        case .code: return 5
        case .file: return 5
        }
    }

    var radius: CGFloat {
        switch self {
        case .code: return OrbitTokens.Radius.inlineCode
        case .file: return OrbitTokens.Radius.row
        }
    }

    private static let mutedCodeFill = Color(
        light: Color(red: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255).opacity(0.8),
        dark: Color.white.opacity(0.04)
    )
    private static let mutedCodeRing = Color(
        light: Color(red: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255).opacity(0.62),
        dark: Color(red: 0x34 / 255, green: 0x34 / 255, blue: 0x37 / 255).opacity(0.75)
    )
    private static let mutedFileRing = Color(
        light: Color(red: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255).opacity(0.65),
        dark: Color(red: 0x3C / 255, green: 0x3C / 255, blue: 0x40 / 255).opacity(0.75)
    )

    func fill(muted: Bool) -> Color {
        switch self {
        case .code: return muted ? Self.mutedCodeFill : Self.codeFill
        case .file: return Self.fileFill
        }
    }

    func ring(muted: Bool) -> Color {
        switch self {
        case .code: return muted ? Self.mutedCodeRing : Self.codeRing
        case .file: return muted ? Self.mutedFileRing : Self.fileRing
        }
    }

    /// Dynamic AppKit twins of `fill(muted:)` / `ring(muted:)` for `ProseChipLayoutManager` so
    /// selectable `NSTextView` prose draws identical light/dark chips to `ProseChipUnderlay`.
    func nsFill(muted: Bool) -> NSColor {
        switch self {
        case .code: return muted ? Self.nsMutedCodeFill : Self.nsCodeFill
        case .file: return Self.nsFileFill
        }
    }

    func nsRing(muted: Bool) -> NSColor {
        switch self {
        case .code: return muted ? Self.nsMutedCodeRing : Self.nsCodeRing
        case .file: return muted ? Self.nsMutedFileRing : Self.nsFileRing
        }
    }

    private static let nsCodeFill = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255, alpha: 1),
        dark: NSColor.white.withAlphaComponent(0.06)
    )
    private static let nsMutedCodeFill = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255, alpha: 0.8),
        dark: NSColor.white.withAlphaComponent(0.04)
    )
    private static let nsCodeRing = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x34 / 255, green: 0x34 / 255, blue: 0x37 / 255, alpha: 1)
    )
    private static let nsMutedCodeRing = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255, alpha: 0.62),
        dark: NSColor(srgbRed: 0x34 / 255, green: 0x34 / 255, blue: 0x37 / 255, alpha: 0.75)
    )
    private static let nsFileFill = NSColor.orbitDynamic(
        light: .white,
        dark: NSColor.white.withAlphaComponent(0.05)
    )
    private static let nsFileRing = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x3C / 255, green: 0x3C / 255, blue: 0x40 / 255, alpha: 1)
    )
    private static let nsMutedFileRing = NSColor.orbitDynamic(
        light: NSColor(srgbRed: 0xDE / 255, green: 0xE0 / 255, blue: 0xE3 / 255, alpha: 0.65),
        dark: NSColor(srgbRed: 0x3C / 255, green: 0x3C / 255, blue: 0x40 / 255, alpha: 0.75)
    )
}

extension NSColor {
    /// Dynamic `NSColor` switching directly on `appearance.name` (zero array allocation per resolve).
    static func orbitDynamic(light: NSColor, dark: NSColor) -> NSColor {
        NSColor(name: nil) { appearance in
            switch appearance.name {
            case .darkAqua, .vibrantDark, .accessibilityHighContrastDarkAqua, .accessibilityHighContrastVibrantDark:
                return dark
            default:
                return light
            }
        }
    }

    static let orbitText1 = orbitDynamic(
        light: NSColor(srgbRed: 0x1F / 255, green: 0x23 / 255, blue: 0x29 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0xC9 / 255, green: 0xCE / 255, blue: 0xD5 / 255, alpha: 1)
    )
    static let orbitText2 = orbitDynamic(
        light: NSColor(srgbRed: 0x64 / 255, green: 0x6A / 255, blue: 0x73 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0xA7 / 255, green: 0xAD / 255, blue: 0xB6 / 255, alpha: 1)
    )
    static let orbitText3 = orbitDynamic(
        light: NSColor(srgbRed: 0x8F / 255, green: 0x95 / 255, blue: 0x9E / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x9A / 255, green: 0x9F / 255, blue: 0xA8 / 255, alpha: 1)
    )
    static let orbitBrand = orbitDynamic(
        light: NSColor(srgbRed: 0x33 / 255, green: 0x70 / 255, blue: 0xFF / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x5B / 255, green: 0x8C / 255, blue: 0xFF / 255, alpha: 1)
    )
    static let orbitBrandTint = orbitDynamic(
        light: NSColor(srgbRed: 0xEA / 255, green: 0xF1 / 255, blue: 0xFF / 255, alpha: 1),
        dark: NSColor(srgbRed: 91 / 255, green: 140 / 255, blue: 1, alpha: 0.16)
    )
    static let orbitBgSunken = orbitDynamic(
        light: NSColor(srgbRed: 0xF7 / 255, green: 0xF8 / 255, blue: 0xFA / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x17 / 255, green: 0x17 / 255, blue: 0x1A / 255, alpha: 1)
    )
    static let orbitBorderSubtle = orbitDynamic(
        light: NSColor(srgbRed: 0xEC / 255, green: 0xEE / 255, blue: 0xF1 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x34 / 255, green: 0x34 / 255, blue: 0x37 / 255, alpha: 1)
    )
    static let orbitWarningSolid = orbitDynamic(
        light: NSColor(srgbRed: 0xFA / 255, green: 0x8C / 255, blue: 0x16 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0xE0 / 255, green: 0x90 / 255, blue: 0x2B / 255, alpha: 1)
    )
    static let orbitErrorSolid = orbitDynamic(
        light: NSColor(srgbRed: 0xD4 / 255, green: 0x38 / 255, blue: 0x0D / 255, alpha: 1),
        dark: NSColor(srgbRed: 0xE5 / 255, green: 0x61 / 255, blue: 0x3C / 255, alpha: 1)
    )
    static let orbitSuccessSolid = orbitDynamic(
        light: NSColor(srgbRed: 0x2E / 255, green: 0xA1 / 255, blue: 0x21 / 255, alpha: 1),
        dark: NSColor(srgbRed: 0x3F / 255, green: 0xB4 / 255, blue: 0x5B / 255, alpha: 1)
    )
    static let orbitQuoteBar = NSColor.secondaryLabelColor.withAlphaComponent(0.4)
}

@available(macOS 15, *)
struct ProseChip: TextAttribute {
    /// Which chip of the text: the runs one chip's words are laid in (its kerned last character is a run of its
    /// own) are drawn as one chip.
    let id: Int
    let kind: ProseChipKind
    /// Quieter contrast inside secondary bilingual English originals so chips don't overpower primary prose.
    let muted: Bool
}

/// Draws each marked run's chip and nothing else: the underlay `proseChipped()` lays under the words. A text the reader
/// can select is drawn by SwiftUI's own selectable text, which takes no custom renderer, so the chips come from an
/// unselectable copy of the same text, laid out at the same size, under it.
@available(macOS 15, *)
struct ProseChipUnderlay: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        var lineSpans: [[(chip: ProseChip, bounds: CGRect)]] = []
        var lastLineForChip: [Int: Int] = [:]
        for (lineIndex, line) in layout.enumerated() {
            // One chip per run of the line's runs that carry the same chip, over their bounds together.
            var spans: [(chip: ProseChip, bounds: CGRect)] = []
            for run in line {
                guard let chip = run[ProseChip.self] else { continue }
                let bounds = run.typographicBounds.rect
                if let last = spans.last, last.chip.id == chip.id {
                    spans[spans.count - 1].bounds = last.bounds.union(bounds)
                } else {
                    spans.append((chip, bounds))
                }
                lastLineForChip[chip.id] = lineIndex
            }
            lineSpans.append(spans)
        }
        for (lineIndex, spans) in lineSpans.enumerated() {
            for span in spans {
                let kind = span.chip.kind
                let muted = span.chip.muted
                // Out over the kerned room before the words; clamp to x >= 0 so a chip that wraps
                // onto the start of a continuation line never clips past the leading edge.
                // `typographicBounds.rect` already carries CJK-inflated line height, so trim 0.5pt
                // top and bottom rather than expanding outward — keeps wrapped chip rows airy like web.
                let leftPad = min(kind.padding, max(0, span.bounds.minX))
                let isLastLine = lastLineForChip[span.chip.id] == lineIndex
                let rightAdjust = isLastLine ? -ProseChipKind.outerGap : 2
                let rect = CGRect(x: span.bounds.minX - leftPad, y: span.bounds.minY + 0.5,
                                  width: span.bounds.width + leftPad + rightAdjust,
                                  height: max(12, span.bounds.height - 1))
                let strokeWidth: CGFloat = muted ? 0.75 : 1
                let shape = RoundedRectangle(cornerRadius: kind.radius, style: .continuous)
                    .path(in: rect.insetBy(dx: strokeWidth / 2, dy: strokeWidth / 2))
                context.fill(shape, with: .color(kind.fill(muted: muted)))
                context.stroke(shape, with: .color(kind.ring(muted: muted)), lineWidth: strokeWidth)
            }
        }
    }
}
#endif

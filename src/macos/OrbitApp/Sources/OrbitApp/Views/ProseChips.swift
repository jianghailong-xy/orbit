#if os(macOS)
import SwiftUI
import OrbitKit

/// The chips a message's prose draws behind some of its words, as the web does (board docs/mocks/macos-web-alignment,
/// session rows "Inline code" and "Orbit links"):
/// - inline `code` on a `--bg-sunken` chip with a 1pt `--border` edge and 4pt corners, at 12.3 mono (`.md code`);
/// - a link to an Orbit object (`orbit-task:`, `orbit-project:`, …) as brand text on a 10% brand chip with a 30% brand
///   ring and 6pt corners (`.md-reference`).
///
/// SwiftUI can neither pad nor round a run's background, so the runs are marked (`ProseChip`) and a text renderer
/// (`ProseChipRenderer`, macOS 15) draws the chip behind each marked run before the text. The chip's side padding is
/// made room for by kerning: the character before the run and the run's last character are kerned by the padding.
/// Before macOS 15 the code keeps the flat tint it had.
enum ProseChips {
    /// The schemes of an Orbit object's link (web `ORBIT_REFERENCE_RE`).
    static let referenceSchemes: Set<String> = [
        "orbit-list", "orbit-task", "orbit-session", "orbit-project", "orbit-workspace", "orbit-machine",
    ]

    static func isReference(_ url: URL) -> Bool {
        url.scheme.map { referenceSchemes.contains($0.lowercased()) } ?? false
    }

    /// The prose as one `Text`, its code (when `codeChips`) and its Orbit links marked as chips.
    static func text(_ source: AttributedString, codeChips: Bool) -> Text {
        guard #available(macOS 15, *) else { return Text(tinted(source, codeChips: codeChips)) }
        var attributed = source
        var chips: [(range: Range<AttributedString.Index>, kind: ProseChipKind)] = []
        for run in attributed.runs {
            if codeChips, run.inlinePresentationIntent?.contains(.code) == true {
                chips.append((run.range, .code))
            } else if let url = run.link, isReference(url) {
                chips.append((run.range, .reference))
            }
        }
        guard !chips.isEmpty else { return Text(attributed) }
        for chip in chips {
            let pad = chip.kind.padding
            if chip.kind == .code { attributed[chip.range].swiftUI.font = .orbitInlineCode }
            // Room for the chip's padding: after the character before it, and after its own last one.
            if chip.range.lowerBound > attributed.startIndex {
                let before = attributed.characters.index(before: chip.range.lowerBound)
                attributed[before..<chip.range.lowerBound].swiftUI.kern = pad
            }
            let last = attributed.characters.index(before: chip.range.upperBound)
            attributed[last..<chip.range.upperBound].swiftUI.kern = pad
        }
        var text = Text(verbatim: "")
        var cursor = attributed.startIndex
        for chip in chips {
            if cursor < chip.range.lowerBound {
                text = text + Text(AttributedString(attributed[cursor..<chip.range.lowerBound]))
            }
            text = text + Text(AttributedString(attributed[chip.range])).customAttribute(ProseChip(kind: chip.kind))
            cursor = chip.range.upperBound
        }
        if cursor < attributed.endIndex {
            text = text + Text(AttributedString(attributed[cursor..<attributed.endIndex]))
        }
        return text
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
    case code, reference

    /// The space each side of the words: the web's padding (5) plus its border (code) or less its -1 margin (a link).
    var padding: CGFloat { self == .code ? 6 : 4 }
    var radius: CGFloat { self == .code ? OrbitTokens.Radius.inlineCode : OrbitTokens.Radius.row }
    var fill: Color {
        self == .code ? OrbitTokens.Palette.bgSunken : OrbitTokens.Palette.brand.opacity(0.10)
    }
    var ring: Color {
        self == .code ? OrbitTokens.Palette.border : OrbitTokens.Palette.brand.opacity(0.30)
    }
}

@available(macOS 15, *)
struct ProseChip: TextAttribute {
    let kind: ProseChipKind
}

/// Draws each marked run's chip, then the text over it.
@available(macOS 15, *)
struct ProseChipRenderer: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            for run in line {
                guard let chip = run[ProseChip.self] else { continue }
                let bounds = run.typographicBounds.rect
                // Out over the kerned room before the run; the room after it is inside the run already.
                let rect = CGRect(x: bounds.minX - chip.kind.padding, y: bounds.minY - 1.5,
                                  width: bounds.width + chip.kind.padding, height: bounds.height + 3)
                let shape = RoundedRectangle(cornerRadius: chip.kind.radius, style: .continuous)
                    .path(in: rect.insetBy(dx: 0.5, dy: 0.5))
                context.fill(shape, with: .color(chip.kind.fill))
                context.stroke(shape, with: .color(chip.kind.ring), lineWidth: 1)
            }
        }
        for line in layout { context.draw(line) }
    }
}

extension View {
    /// Draws the prose chips (`ProseChips`) of every text inside: macOS 15 and later.
    @ViewBuilder func proseChips() -> some View {
        if #available(macOS 15, *) {
            textRenderer(ProseChipRenderer())
        } else {
            self
        }
    }
}
#endif

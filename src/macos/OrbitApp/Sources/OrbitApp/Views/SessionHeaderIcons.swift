import SwiftUI

/// The macOS session header's two glyphs, mirroring web's `SessionHeaderIcons.tsx`
/// (`docs/mocks/session-header-share-more`, `docs/mocks/session-header-share-tray`,
/// `docs/mocks/session-header-icon-size` B): 18pt vectors from a 16×16 viewBox — a horizontal `⋯`
/// and the open-tray share arrow — inside 30×30 buttons 14pt apart.
///
/// Drawn as SwiftUI `Shape`s rather than asset-catalog images so the shared sources compile
/// cleanly for both macOS (which ships no compiled asset catalog) and iOS.
struct SessionHeaderMoreIcon: View {
    var size: CGFloat = 18

    var body: some View {
        MoreDotsShape()
            .frame(width: size, height: size)
    }

    private struct MoreDotsShape: Shape {
        func path(in rect: CGRect) -> Path {
            let s = min(rect.width, rect.height) / 16
            let ox = rect.midX - 8 * s
            let oy = rect.midY - 8 * s
            let r = 1.45 * s
            var path = Path()
            for cx: CGFloat in [3, 8, 13] {
                let x = ox + cx * s
                let y = oy + 8 * s
                path.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
            }
            return path
        }
    }
}

struct SessionHeaderShareIcon: View {
    var size: CGFloat = 18

    var body: some View {
        ShareTrayShape()
            .stroke(style: StrokeStyle(lineWidth: 1.35 * (size / 16), lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
    }

    private struct ShareTrayShape: Shape {
        func path(in rect: CGRect) -> Path {
            let s = min(rect.width, rect.height) / 16
            let ox = rect.midX - 8 * s
            let oy = rect.midY - 8 * s
            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: ox + x * s, y: oy + y * s)
            }

            var path = Path()
            // M2 8.5v2.7a2.6 2.6 0 0 0 2.6 2.6h6.8a2.6 2.6 0 0 0 2.6-2.6V8.5
            path.move(to: p(2, 8.5))
            path.addArc(tangent1End: p(2, 13.8), tangent2End: p(14, 13.8), radius: 2.6 * s)
            path.addArc(tangent1End: p(14, 13.8), tangent2End: p(14, 8.5), radius: 2.6 * s)
            path.addLine(to: p(14, 8.5))

            // M8 1.8v8
            path.move(to: p(8, 1.8))
            path.addLine(to: p(8, 9.8))

            // M4.45 5.35 8 1.8l3.55 3.55
            path.move(to: p(4.45, 5.35))
            path.addLine(to: p(8, 1.8))
            path.addLine(to: p(11.55, 5.35))
            return path
        }
    }
}

#if os(macOS)
/// The chat panel header's glyphs (`docs/mocks/macos-chat-header-icons`): web's `HeaderNewIcon`, `HeaderArrowIcon`
/// and `HeaderCloseIcon`, and the assistant's `HeaderHistoryIcon` and `HeaderBackIcon`, in the session header's stroke. Named by the SF Symbol each stands in for.
struct SessionHeaderLineIcon: View {
    enum Glyph: String {
        case new = "plus"
        case open = "arrow.right"
        case close = "xmark"
        case history = "clock.arrow.circlepath"
        case back = "chevron.left"
    }

    let glyph: Glyph
    var size: CGFloat = 18

    var body: some View {
        LineShape(glyph: glyph)
            .stroke(style: StrokeStyle(lineWidth: 1.35 * (size / 16), lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
    }

    private struct LineShape: Shape {
        let glyph: Glyph

        func path(in rect: CGRect) -> Path {
            let s = min(rect.width, rect.height) / 16
            let ox = rect.midX - 8 * s
            let oy = rect.midY - 8 * s
            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: ox + x * s, y: oy + y * s)
            }

            var path = Path()
            switch glyph {
            case .new:
                path.addLines([p(8, 2.2), p(8, 13.8)])
                path.addLines([p(2.2, 8), p(13.8, 8)])
            case .open:
                path.addLines([p(2.4, 8), p(13.6, 8)])
                path.addLines([p(9.2, 3.6), p(13.6, 8), p(9.2, 12.4)])
            case .close:
                path.addLines([p(3.2, 3.2), p(12.8, 12.8)])
                path.addLines([p(12.8, 3.2), p(3.2, 12.8)])
            case .back:
                path.addLines([p(10.2, 2.8), p(5, 8), p(10.2, 13.2)])
            case .history:
                // M2 8a6 6 0 1 0 6-6 6.5 6.5 0 0 0-4.5 1.83L2 5.33: the long way round from the left to the top, then
                // back along the 6.5 arc to the arrow's tip.
                path.move(to: p(2, 8))
                path.addArc(center: p(8, 8), radius: 6 * s, startAngle: .degrees(180), endAngle: .degrees(-90), clockwise: true)
                path.addArc(center: p(8, 8.5), radius: 6.5 * s, startAngle: .degrees(-90), endAngle: .degrees(-134), clockwise: true)
                path.addLine(to: p(2, 5.33))
                path.addLines([p(2, 2), p(2, 5.33), p(5.33, 5.33)])
                path.addLines([p(8, 4.7), p(8, 8), p(10.4, 9.35)])
            }
            return path
        }
    }
}

/// Hover tile for the macOS session header's icon buttons, matching web's `variant="text"` buttons
/// (`.workspace-header-more` / `.workspace-header-share` + `Button.css`): transparent at rest,
/// rounded hover fill under the pointer.
struct MacSessionHeaderActionChrome: ViewModifier {
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                    .fill(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
            )
            .onHover { hovering = $0 }
    }
}
#endif

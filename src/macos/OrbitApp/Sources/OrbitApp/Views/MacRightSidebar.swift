#if os(macOS)
import AppKit
import OrbitKit
import SwiftUI

/// `.app-shell .app-main > .app-view` and every docked macOS right sidebar card:
/// white card (`--bg-base`), 1pt `--border-subtle` stroke, 12pt continuous corners,
/// and a subtle elevation shadow.
struct MacPanelSurface: View {
    var radius: CGFloat = OrbitTokens.Radius.panel

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(OrbitTokens.Palette.bgBase)
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
    }
}

/// `.app-shell :is(.session-project-column-over, .ss-column-over, .wk-chat-panel.is-over)`:
/// the same 12pt rounded white panel floating one level up over a narrow main pane (`--panel-float`).
struct MacFloatingPanelSurface: View {
    var radius: CGFloat = OrbitTokens.Radius.panel

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(OrbitTokens.Palette.bgBase)
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.08), radius: 3, y: 2)
            .shadow(color: .black.opacity(0.14), radius: 20, y: 8)
    }
}

/// The 8pt canvas gap between two side-by-side panels that doubles as a column resize handle
/// (web `.app-shell .session-resizer:has(+ :is(.session-project-column, .ss-column))`): transparent
/// at rest so the canvas shows cleanly between the rounded panels, drawing a centered 1pt `--brand`
/// line while hovered or dragged.
struct PanelGapDivider: View {
    @Binding var width: CGFloat
    let range: ClosedRange<CGFloat>
    var invertDrag: Bool = false
    @State private var hovering = false
    @State private var dragStart: CGFloat?

    var body: some View {
        ZStack {
            Color.clear
            if hovering || dragStart != nil {
                Rectangle()
                    .fill(OrbitTokens.Palette.brand)
                    .frame(width: 1)
            }
        }
        .frame(width: OrbitTokens.Space.panelGap)
        .contentShape(Rectangle())
        .onHover { inside in
            hovering = inside
            if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
        }
        .gesture(
            DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .onChanged { value in
                    let start = dragStart ?? width
                    if dragStart == nil { dragStart = width }
                    let delta = invertDrag ? -value.translation.width : value.translation.width
                    width = min(max(start + delta, range.lowerBound), range.upperBound)
                }
                .onEnded { _ in dragStart = nil }
        )
        .accessibilityHidden(true)
    }
}

/// Width and drag-resize policy for a docked macOS right sidebar.
enum MacRightSidebarResize {
    /// Non-resizable column separated by an invariant 8pt canvas gap.
    case fixed(CGFloat)
    /// User-resizable column separated by an 8pt `PanelGapDivider` drag handle.
    case resizable(width: Binding<CGFloat>, range: ClosedRange<CGFloat>)

    var resolvedWidth: CGFloat {
        switch self {
        case .fixed(let width):
            return width
        case .resizable(let width, let range):
            return min(max(width.wrappedValue, range.lowerBound), range.upperBound)
        }
    }
}

/// Shared docked macOS right-sidebar shell: separates the right sidebar from the adjacent panel
/// by the 8pt canvas gap (fixed spacer or `PanelGapDivider`) and frames its content in a 12pt
/// continuous rounded `MacPanelSurface` card.
struct MacRightSidebarDocked<Content: View>: View {
    let sizing: MacRightSidebarResize
    var radius: CGFloat = OrbitTokens.Radius.panel
    @ViewBuilder let content: () -> Content

    var body: some View {
        switch sizing {
        case .fixed(let width):
            Spacer().frame(width: OrbitTokens.Space.panelGap)
            card(width: width)
        case .resizable(let width, let range):
            PanelGapDivider(width: width, range: range, invertDrag: true)
            card(width: sizing.resolvedWidth)
        }
    }

    /// The card starts under the window bar (y = 52pt), as the main panel's does. The card has its own stretch of the
    /// bar above it, so a head that stands there (`macWindowBarHead`, where `macRightCardHeadOnBar` says so) is drawn
    /// on the bar; any other content starts at the card's top (`macWindowBarColumn`).
    private func card(width: CGFloat) -> some View {
        content()
            .environment(\.macRightCardHeadOnBar, true)
            .macWindowBarColumn()
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .clipShape(MacWindowBarPanelShape(radius: radius))
            .background { MacPanelSurface(radius: radius).padding(.top, MacChromeLayout.windowBarHeight) }
    }
}

private struct MacRightCardHeadOnBarKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Set for a docked right-hand card (`MacRightSidebarDocked`) and the expanded file preview: the card has its own
    /// stretch of the window bar above it, so its head (project sessions, session settings, the task, the file
    /// preview) stands on the bar there. A floating card (`MacRightSidebarOverlay`) has none: it floats over the
    /// conversation, whose own head holds the bar above it, so the floating card keeps its head inside, under the bar.
    var macRightCardHeadOnBar: Bool {
        get { self[MacRightCardHeadOnBarKey.self] }
        set { self[MacRightCardHeadOnBarKey.self] = newValue }
    }
}

/// Shared narrow-window floating macOS right-sidebar shell: floats on the trailing edge of the
/// main panel in `MacFloatingPanelSurface` with 12pt continuous corners and Esc-to-close support.
struct MacRightSidebarOverlay<Content: View>: View {
    let width: CGFloat
    var radius: CGFloat = OrbitTokens.Radius.panel
    var onDismiss: (() -> Void)? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .background { MacFloatingPanelSurface(radius: radius) }
            // Under the window bar (y = 52pt), as the docked cards are.
            .padding(.top, MacChromeLayout.windowBarHeight)
            .onExitCommand { onDismiss?() }
    }
}
#endif

#if os(macOS)
import SwiftUI
import OrbitKit

// Shared desktop Wiki chrome on macOS, matching `src/web/src/index.css` `.wk-*` rules.
// Kept macOS-only so iPhone and iPad views and OrbitKit parity tests remain untouched.

/// A breadcrumb trail at the top of a macOS Wiki page (`Wiki › Category`, `Wiki › Plan`, `Wiki › Activity`,
/// `Wiki › Settings`, etc.), matching the web's `.wk-crumb`.
struct MacWikiCrumb: View {
    struct Item: Identifiable {
        let id: String
        let title: String
        let action: (() -> Void)?

        init(_ title: String, action: (() -> Void)? = nil) {
            self.id = title
            self.title = title
            self.action = action
        }
    }

    let items: [Item]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                if index > 0 {
                    Image(systemName: "chevron.right")
                        .font(.orbitChevronFine)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                }
                if let action = item.action {
                    MacWikiCrumbLink(title: item.title, action: action)
                } else {
                    Text(item.title)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

private struct MacWikiCrumbLink: View {
    let title: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.orbitNote)
                .foregroundStyle(hovering ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                .underline(hovering)
                .lineLimit(1)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// Hoverable row wrapper for the macOS Wiki directory column (`.wk-toc-item`): 32pt tall (or custom), 6pt corners,
/// `--bg-hover` on hover and `--brand-tint` when active.
struct MacWikiTocButton<Label: View>: View {
    let active: Bool
    var height: CGFloat
    var leadingPadding: CGFloat
    var trailingPadding: CGFloat
    var showsActiveBackground: Bool
    let action: () -> Void
    let label: Label

    @State private var hovering = false

    init(active: Bool, height: CGFloat = 32, leadingPadding: CGFloat = 8, trailingPadding: CGFloat = 8,
         showsActiveBackground: Bool = true, action: @escaping () -> Void, @ViewBuilder label: () -> Label) {
        self.active = active
        self.height = height
        self.leadingPadding = leadingPadding
        self.trailingPadding = trailingPadding
        self.showsActiveBackground = showsActiveBackground
        self.action = action
        self.label = label()
    }

    private var fill: Color {
        if active && showsActiveBackground {
            return OrbitTokens.Palette.brandTint
        }
        return hovering ? OrbitTokens.Palette.bgHover : Color.clear
    }

    var body: some View {
        Button(action: action) {
            label
                .padding(.leading, leadingPadding)
                .padding(.trailing, trailingPadding)
                .frame(maxWidth: .infinity, minHeight: height, maxHeight: height, alignment: .leading)
                .background(fill, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// Hover highlight for the space picker trigger in the directory column's top bar (`.wk-name-title .wk-select`).
struct MacWikiSpaceTrigger<Label: View>: View {
    let label: Label
    @State private var hovering = false

    init(@ViewBuilder label: () -> Label) {
        self.label = label()
    }

    var body: some View {
        label
            .padding(.horizontal, 6)
            .frame(height: 32)
            .background(hovering ? OrbitTokens.Palette.bgHover : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

/// A bordered desktop Wiki card (`.wk-home > .wk-pl-cat`, `.wk-card`, `.wk-settings-card`): white surface,
/// 1pt `--border-subtle` edge, 10pt corners.
struct MacWikiCard<Content: View>: View {
    var borderColor: Color
    var backgroundColor: Color
    let content: Content

    init(borderColor: Color = OrbitTokens.Palette.borderSubtle,
         backgroundColor: Color = OrbitTokens.Palette.bgBase,
         @ViewBuilder content: () -> Content) {
        self.borderColor = borderColor
        self.backgroundColor = backgroundColor
        self.content = content()
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(backgroundColor, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 1)
            )
    }
}

/// A hoverable clickable list row inside a desktop Wiki card.
struct MacWikiHoverRow<Content: View>: View {
    var verticalPadding: CGFloat
    var horizontalPadding: CGFloat
    let action: () -> Void
    let label: Content

    @State private var hovering = false

    init(verticalPadding: CGFloat = 10, horizontalPadding: CGFloat = 18,
         action: @escaping () -> Void, @ViewBuilder label: () -> Content) {
        self.verticalPadding = verticalPadding
        self.horizontalPadding = horizontalPadding
        self.action = action
        self.label = label()
    }

    var body: some View {
        Button(action: action) {
            label
                .padding(.horizontal, horizontalPadding)
                .padding(.vertical, verticalPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(hovering ? OrbitTokens.Palette.bgHover.opacity(0.65) : Color.clear)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// A web-style status/count pill in amber (`needs-you`).
struct MacWikiCountPill: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.orbitBadge.weight(.semibold).monospacedDigit())
            .foregroundStyle(OrbitTokens.Palette.warningSolid)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 18)
            .background(OrbitTokens.Palette.warningSolid.opacity(0.14), in: Capsule())
    }
}

/// The web's `Shared · Live` green pill for the directory column footer (`.session-shared-pill`).
struct MacWikiLiveShareButton: View {
    let title: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "globe")
                    .font(.orbitSubtext)
                Text(title)
                    .font(.orbitSubtext.weight(.medium))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .foregroundStyle(OrbitTokens.Palette.successSolid)
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(OrbitTokens.Palette.successSolid.opacity(hovering ? 0.16 : 0.10),
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.successSolid.opacity(0.35), lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// A subtle bordered button for the directory column footer (`Settings`, `Share`).
struct MacWikiFootButton: View {
    let title: String
    let glyph: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: glyph)
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                Text(title)
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(hovering ? OrbitTokens.Palette.bgHover : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}
#endif

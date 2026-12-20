import SwiftUI
import OrbitKit

/// Unified right-sidebar Chat toggle across Wiki, Drive, and Scheduled
/// (docs/mocks/page-chat-trigger/01-desktop-board.html, 02-mobile-decisions-board.html).
///
/// Three orthogonal visual slots:
/// - Container: neutral raised chrome at rest, brand-tinted while open (`open == true`).
/// - Leading icon: `bubble.left.and.bubble.right` at rest, spinner in place while `working`.
/// - Trailing badge: amber count capsule when `needsYouCount > 0`, else green check when `updated && !open`.
struct PageChatButton: View {
    let open: Bool
    var working: Bool = false
    var needsYouCount: Int = 0
    var updated: Bool = false
    /// True in compact mobile toolbars or narrow header bars: icon-only with corner-anchored badge.
    var compact: Bool = false
    /// True for in-page header pills (macOS Wiki/Drive/Scheduled); false inside native iOS `.toolbar` items.
    var pillChrome: Bool = true
    var label: String = "Chat"
    var countAccessibilityLabel: String? = nil
    var identifier: String = "page-chat-button"
    let action: () -> Void

    private var showUpdated: Bool { needsYouCount == 0 && updated && !open }

    private var glyphName: String {
        open && compact ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right"
    }

    private var resolvedAccessibilityLabel: String {
        if needsYouCount > 0 {
            let countWord = countAccessibilityLabel ?? (needsYouCount == 1 ? "1 needs you" : "\(needsYouCount) need you")
            return "\(label), \(countWord)"
        }
        if working { return "\(label), Working…" }
        if showUpdated { return "\(label), Updated" }
        return label
    }

    var body: some View {
        Button(action: action) {
            if compact {
                compactBody
            } else {
                pillBody
            }
        }
        .modifier(ChromeStyle(pillChrome: pillChrome))
        .help(resolvedAccessibilityLabel)
        .accessibilityLabel(resolvedAccessibilityLabel)
        .accessibilityAddTraits(open ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    private var pillBody: some View {
        HStack(spacing: 6) {
            leadingGlyph
            Text(label)
                .font(pillChrome ? .orbitSidebarLabel.weight(open ? .semibold : .medium) : .subheadline.weight(open ? .semibold : .regular))
            if needsYouCount > 0 {
                countBadge
            } else if showUpdated {
                updatedBadge
            }
        }
        .foregroundStyle(open ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
        .padding(.horizontal, pillChrome ? 11 : 4)
        .frame(height: pillChrome ? 32 : nil)
        .background {
            if pillChrome {
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(open ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.bgRaised)
            }
        }
        .overlay {
            if pillChrome {
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(open ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.border, lineWidth: 1)
            }
        }
        .contentShape(Rectangle())
    }

    private var compactBody: some View {
        ZStack {
            leadingGlyph
                .foregroundStyle(open ? OrbitTokens.Palette.brand : Color.primary)
        }
        .frame(minWidth: 28, minHeight: 28)
        .overlay(alignment: .topTrailing) {
            if needsYouCount > 0 {
                countBadge.offset(x: 6, y: -4)
            } else if showUpdated {
                updatedBadge.offset(x: 5, y: -3)
            }
        }
        .padding(.horizontal, pillChrome ? 8 : 0)
        .frame(height: pillChrome ? 32 : nil)
        .background {
            if pillChrome {
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(open ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.bgRaised)
            }
        }
        .overlay {
            if pillChrome {
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(open ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.border, lineWidth: 1)
            }
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var leadingGlyph: some View {
        if working {
            ProgressView()
                .controlSize(.small)
                .frame(width: 14, height: 14)
        } else {
            Image(systemName: glyphName)
                .font(.orbitSubtext)
        }
    }

    private var countBadge: some View {
        Text(needsYouCount > 99 ? "99+" : "\(needsYouCount)")
            .font(.orbitMeta.weight(.bold).monospacedDigit())
            .foregroundStyle(.white)
            .padding(.horizontal, 5)
            .frame(minWidth: 16, minHeight: 16)
            .background(Color.orange, in: Capsule())
    }

    private var updatedBadge: some View {
        Image(systemName: "checkmark")
            .font(.orbitMicroLabel.weight(.bold))
            .foregroundStyle(.white)
            .frame(width: 16, height: 16)
            .background(Color.green, in: Circle())
    }
}

private struct ChromeStyle: ViewModifier {
    let pillChrome: Bool

    func body(content: Content) -> some View {
        if pillChrome {
            content.buttonStyle(.plain)
        } else {
            content
        }
    }
}

#if os(iOS)
/// Top-bar trailing Chat toggle for Wiki screens on iPhone and iPad.
struct WikiChatToolbarButton: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var hSize

    var body: some View {
        if let chat = model.wikiChat, let space = model.wiki?.currentSpace,
           WikiChatLogic.fabShown(settingsOnTop: model.nav.wikiSettingsOnTop, hasSpace: true) {
            let counts = chat.chatButtonCounts(space.id)
            PageChatButton(
                open: chat.presented && !chat.asSheet,
                working: counts.working,
                needsYouCount: counts.needsYou,
                updated: counts.updated > 0,
                compact: hSize == .compact,
                pillChrome: false,
                identifier: "wiki-chat-button"
            ) {
                if chat.presented { chat.closeByOwner() } else { chat.openFromButton(spaceID: space.id) }
            }
        }
    }
}

extension View {
    /// Mounts `WikiChatToolbarButton` in the top-right navigation bar on iPhone and iPad Wiki pages.
    func wikiChatToolbar() -> some View {
        toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                WikiChatToolbarButton()
            }
        }
    }
}
#endif

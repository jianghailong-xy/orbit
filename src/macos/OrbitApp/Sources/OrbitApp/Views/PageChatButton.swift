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
                .font(pillChrome ? ChatButtonStyle.pillFont.weight(open ? .semibold : .medium) : .subheadline.weight(open ? .semibold : .regular))
            if needsYouCount > 0 {
                countBadge
            } else if showUpdated {
                updatedBadge
            }
        }
        .foregroundStyle(open ? ChatButtonStyle.brand : ChatButtonStyle.text1)
        .padding(.horizontal, pillChrome ? 11 : 4)
        .frame(height: pillChrome ? 32 : nil)
        .background {
            if pillChrome {
                RoundedRectangle(cornerRadius: ChatButtonStyle.radius, style: .continuous)
                    .fill(open ? ChatButtonStyle.brandTint : ChatButtonStyle.bgRaised)
            }
        }
        .overlay {
            if pillChrome {
                RoundedRectangle(cornerRadius: ChatButtonStyle.radius, style: .continuous)
                    .strokeBorder(open ? ChatButtonStyle.brandBorder : ChatButtonStyle.border, lineWidth: 1)
            }
        }
        .contentShape(Rectangle())
    }

    private var compactBody: some View {
        ZStack {
            leadingGlyph
                .foregroundStyle(open ? ChatButtonStyle.brand : Color.primary)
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
                RoundedRectangle(cornerRadius: ChatButtonStyle.radius, style: .continuous)
                    .fill(open ? ChatButtonStyle.brandTint : ChatButtonStyle.bgRaised)
            }
        }
        .overlay {
            if pillChrome {
                RoundedRectangle(cornerRadius: ChatButtonStyle.radius, style: .continuous)
                    .strokeBorder(open ? ChatButtonStyle.brandBorder : ChatButtonStyle.border, lineWidth: 1)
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

/// The pill's colours and type: the Mac's tokens (`OrbitTokens` is macOS-only); the iPhone and iPad, which only
/// mount the button in a navigation bar without pill chrome, take system equivalents.
private enum ChatButtonStyle {
    #if os(macOS)
    static let brand = OrbitTokens.Palette.brand
    static let text1 = OrbitTokens.Palette.text1
    static let brandTint = OrbitTokens.Palette.brandTint
    static let bgRaised = OrbitTokens.Palette.bgRaised
    static let brandBorder = OrbitTokens.Palette.brandBorder
    static let border = OrbitTokens.Palette.border
    static let radius = OrbitTokens.Radius.row
    static var pillFont: Font { .orbitSidebarLabel }
    #else
    static let brand = Color.accentColor
    static let text1 = Color.primary
    static let brandTint = Color.accentColor.opacity(0.12)
    static let bgRaised = Color(.secondarySystemBackground)
    static let brandBorder = Color.accentColor.opacity(0.4)
    static let border = Color(.separator)
    static let radius: CGFloat = 8
    static var pillFont: Font { .subheadline }
    #endif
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

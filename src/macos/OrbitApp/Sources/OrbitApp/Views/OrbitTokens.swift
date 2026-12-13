#if os(macOS)
import SwiftUI

/// The Mac's design tokens: the web's values, so the Mac draws what the web draws (project "macOS client
/// matches the web", board docs/mocks/macos-web-alignment, Shared foundation). Every colour, type size,
/// spacing and radius the Mac's shared foundation uses is here, and only here.
///
/// The region between BEGIN GENERATED and END GENERATED is written by `scripts/gen-mac-tokens.mjs` from
/// `src/web/src/index.css` (the `:root` and `[data-theme='dark']` tokens, the sidebar's `.tp-*` rules and
/// the `.app-shell` panel rules); CI runs `--check`, so do not edit it by hand. The "Mac-only" section
/// after it holds the values that have no CSS counterpart (read from the board's measurements of the
/// built web at 1100×720); the script never touches it. CSS px are Mac points.
///
/// macOS only: the iPhone compiles these same sources and keeps its own (Dynamic Type) look.
enum OrbitTokens {
    // BEGIN GENERATED (scripts/gen-mac-tokens.mjs from src/web/src/index.css) — do not edit by hand

    // MARK: Colours — index.css `:root` (light) and `[data-theme='dark']`

    enum Palette {
        /// `--bg-base`: what a page's panel is filled with.
        static let bgBase = Color(light: OrbitTokens.hex(0xFFFFFF), dark: OrbitTokens.hex(0x202023))
        /// `--bg-raised`: a raised surface: a card, a popover, the wiki chat's panel.
        static let bgRaised = Color(light: OrbitTokens.hex(0xFFFFFF), dark: OrbitTokens.hex(0x2B2B2E))
        /// `--bg-subtle`: a card standing in the composer band (web `.bg-tray`, `.wt-bar`); a table's day heading, a quiet tag; a pane's quiet head and a card that sits in it (Scheduled's right column).
        static let bgSubtle = Color(light: OrbitTokens.hex(0xFAFBFC), dark: OrbitTokens.hex(0x252528))
        /// `--bg-hover`: a row under the pointer.
        static let bgHover = Color(light: OrbitTokens.hex(0xF5F6F7), dark: OrbitTokens.hex(0x343437))
        /// `--bg-hover-strong`: the collapsed rail's workspace monogram circle.
        static let bgHoverStrong = Color(light: OrbitTokens.hex(0xE3E6EB), dark: OrbitTokens.hex(0x424246))
        /// `--fill-muted`: a quiet pill's fill.
        static let fillMuted = Color(light: OrbitTokens.hex(0xF1F1F4), dark: OrbitTokens.hex(0x38383C))
        /// `--bg-sunken`: inline code's chip.
        static let bgSunken = Color(light: OrbitTokens.hex(0xF7F8FA), dark: OrbitTokens.hex(0x17171A))
        /// `--border`.
        static let border = Color(light: OrbitTokens.hex(0xDEE0E3), dark: OrbitTokens.hex(0x424246))
        /// `--border-subtle`: the panel's edge, the sidebar's dividers.
        static let borderSubtle = Color(light: OrbitTokens.hex(0xECEEF1), dark: OrbitTokens.hex(0x343437))
        /// `--text-1`.
        static let text1 = Color(light: OrbitTokens.hex(0x1F2329), dark: OrbitTokens.hex(0xC9CED5))
        /// `--text-2`.
        static let text2 = Color(light: OrbitTokens.hex(0x646A73), dark: OrbitTokens.hex(0xA7ADB6))
        /// `--text-3`.
        static let text3 = Color(light: OrbitTokens.hex(0x8F959E), dark: OrbitTokens.hex(0x9A9FA8))
        /// `--text-4`.
        static let text4 = Color(light: OrbitTokens.hex(0xA8ACB3), dark: OrbitTokens.hex(0x858A93))
        /// `--brand`: links, primary buttons, a selected row's text, focus.
        static let brand = Color(light: OrbitTokens.hex(0x3370FF), dark: OrbitTokens.hex(0x5B8CFF))
        /// `--brand-strong`.
        static let brandStrong = Color(light: OrbitTokens.hex(0x245AE0), dark: OrbitTokens.hex(0x7AA2FF))
        /// `--brand-tint`: a selected row's fill.
        static let brandTint = Color(light: OrbitTokens.hex(0xEAF1FF), dark: Color(red: 91 / 255, green: 140 / 255, blue: 1, opacity: 0.16))
        /// `--brand-border`: the edge of a brand-tinted strip.
        static let brandBorder = Color(light: OrbitTokens.hex(0xBCD3FF), dark: Color(red: 91 / 255, green: 140 / 255, blue: 1, opacity: 0.32))
        /// `--brand-tint-hover`.
        static let brandTintHover = Color(light: OrbitTokens.hex(0xE1EBFF), dark: Color(red: 91 / 255, green: 140 / 255, blue: 1, opacity: 0.24))
        /// `--warning-solid`: the sidebar's waiting counts.
        static let warningSolid = Color(light: OrbitTokens.hex(0xFA8C16), dark: OrbitTokens.hex(0xE0902B))
        /// `--warning-bg`: a warning note's or pill's fill (the wiki chat's offline note, Drive's quota pill).
        static let warningBg = Color(light: OrbitTokens.hex(0xFFF4E6), dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255, opacity: 0.15))
        /// `--warning-border`: a warning note's or pill's edge.
        static let warningBorder = Color(light: OrbitTokens.hex(0xFFD591), dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255, opacity: 0.38))
        /// `--error-solid`: a failed count, a cancelled prerequisite's lock.
        static let errorSolid = Color(light: OrbitTokens.hex(0xD4380D), dark: OrbitTokens.hex(0xE5613C))
        /// `--success-solid`: an online dot.
        static let successSolid = Color(light: OrbitTokens.hex(0x2EA121), dark: OrbitTokens.hex(0x3FB45B))
        /// `--warning`: words that warn: the Drive near its quota.
        static let warning = Color(light: OrbitTokens.hex(0xC2710C), dark: OrbitTokens.hex(0xE0A23B))
        /// `--error`: words that refuse: the Drive full.
        static let error = Color(light: OrbitTokens.hex(0xCF3B35), dark: OrbitTokens.hex(0xF0837B))
        /// `--dot-idle`: an idle project or status dot.
        static let dotIdle = Color(light: OrbitTokens.hex(0xC0C4CC), dark: OrbitTokens.hex(0x4A4E56))
        /// `--tone`: of `.chat-tone-exec`: a shell or job card's rail, icon and kind chip.
        static let toneExec = Color(light: OrbitTokens.hex(0x0D9488), dark: OrbitTokens.hex(0x2DD4BF))
        /// `--canvas`: the window behind the panel, which the sidebar sits on.
        static let canvas = Color(light: OrbitTokens.hex(0xF4F4F4), dark: OrbitTokens.hex(0x17171A))
    }

    // MARK: TypeSize (points) — the web's px

    enum TypeSize {
        /// `.session-title` `font-size`: A list row's title (session rows).
        static let listTitle: CGFloat = 14
        /// `.session-preview` `font-size`: A list row's second line, grey.
        static let listSubtitle: CGFloat = 13
        /// `.page-title` `font-size`: A page's title in its header: semibold.
        static let pageTitle: CGFloat = 20
        /// `.session-time` `font-size`: Glance metadata: a session row's time.
        static let meta: CGFloat = 12.5
        /// `.session-col-title` `font-size`: A column's or a session's header, semibold.
        static let header: CGFloat = 15
        /// `.composer-field textarea.orbit-textarea` `font-size`: The composer's field.
        static let composer: CGFloat = 15
        /// `.tp-nav-shortcut` `font-size`: A sidebar row's shortcut hint (⌘P, ⌘1).
        static let shortcutHint: CGFloat = 12
        /// `.tp-item` `font-size`: a sidebar row's label.
        static let sidebarLabel: CGFloat = 14
        /// `.tp-group-name` `font-size`: a sidebar group's head, semibold.
        static let sidebarGroup: CGFloat = 13
        /// `.tp-brand-name` `font-size`: the brand row's "Orbit", semibold.
        static let brandName: CGFloat = 18
        /// `.tp-brand-logo` `font-size`.
        static let brandLogo: CGFloat = 22
        /// `.tp-ico` `font-size`: a sidebar row's icon.
        static let sidebarIcon: CGFloat = 16
    }

    // MARK: Space (points) — the web's px

    enum Space {
        /// `.app-shell` `--panel-gap`: the canvas between the window's edge and the panel.
        static let panelGap: CGFloat = 8
        /// `.workspace-split` `--pane-gutter`.
        static let paneGutter: CGFloat = 20
        /// `.workspace-split` `--session-col-gutter`: Session column side padding.
        static let sessionColGutter: CGFloat = 12
        /// `.session-row` `padding`: A list row's vertical padding.
        static let listRowV: CGFloat = 6
        /// `.session-row` `padding` (value 2 of the shorthand): A list row's side padding.
        static let listRowH: CGFloat = 8
        /// `.app-view--doc` `padding` (value 2 of the shorthand): A page's side padding (Projects, a project, Tasks).
        static let pageSide: CGFloat = 32
        /// `.tp-section` `padding` (value 2 of the shorthand): a sidebar block's side inset.
        static let sidebarInset: CGFloat = 8
        /// `.tp-item` `padding` (value 2 of the shorthand): a sidebar row's inner side padding.
        static let sidebarRowPadding: CGFloat = 8
        /// `.tp-item` `gap`: the gap between a row's icon and label.
        static let sidebarRowGap: CGFloat = 10
        /// `.tp-divider` `margin`: margins of the line under the fixed rows.
        static let sidebarDividerV: CGFloat = 8
        /// `.tp-divider` `margin` (value 2 of the shorthand).
        static let sidebarDividerH: CGFloat = 16
    }

    // MARK: Radius (points) — the web's px

    enum Radius {
        /// `.app-shell` `--panel-radius`.
        static let panel: CGFloat = 12
        /// `.composer-box` `border-radius`: The composer's box.
        static let composer: CGFloat = 24
        /// `.md code` `border-radius`: An inline code chip.
        static let inlineCode: CGFloat = 4
        /// `.status-pill` `border-radius`: A status pill: fully round.
        static let pill: CGFloat = 999
        /// `.tp-item` `border-radius`: a sidebar row's selection.
        static let row: CGFloat = 6
        /// `.tp-rail-item` `border-radius`: a collapsed rail icon button.
        static let railItem: CGFloat = 8
    }

    // MARK: ListRow (points) — the web's px

    enum ListRow {
        /// `.session-row` `min-height`: A session row: title and preview.
        static let sessionHeight: CGFloat = 64
        /// `.session-folder-row` `height`: A session folder row.
        static let folderHeight: CGFloat = 44
        /// `.task-row` `height`: A task row (one line in the web's table).
        static let taskHeight: CGFloat = 44
    }

    // MARK: Sidebar (points) — the web's px

    enum Sidebar {
        /// `.app-nav` `width`: The rail's width.
        static let width: CGFloat = 264
        /// `.tp-item` `height`.
        static let rowHeight: CGFloat = 36
        /// `.tp-group-head` `height`.
        static let groupHeadHeight: CGFloat = 32
        /// `.tp-brand` `height`.
        static let brandHeight: CGFloat = 52
        /// `.tp-user-trigger` `height`.
        static let accountHeight: CGFloat = 44
        /// `.app-nav.collapsed` `width`: the collapsed icon rail's width.
        static let collapsedWidth: CGFloat = 56
        /// `.tp-rail-item` `width`: a collapsed rail icon button.
        static let railItemSize: CGFloat = 40
        /// `.tp-rail-avatar` `width`: a collapsed rail workspace monogram circle.
        static let railAvatarSize: CGFloat = 28
        /// `.tp-rail-divider` `width`: the line between nav icons and workspaces.
        static let railDividerWidth: CGFloat = 24
    }

    // END GENERATED

    fileprivate static func hex(_ value: UInt32) -> Color {
        Color(red: Double((value >> 16) & 0xFF) / 255,
              green: Double((value >> 8) & 0xFF) / 255,
              blue: Double(value & 0xFF) / 255)
    }
}

// MARK: - Mac-only values (hand-written; scripts/gen-mac-tokens.mjs --check ignores everything below)
// A value is here only because no web rule sets it, or the rule's value is not the one the Mac draws.
// Where the web rule disagrees with the Mac, the rule is named so the difference is visible; the Mac's
// value was not changed (the board's measurements of the built web at 1100×720 are the Mac's reference).

extension OrbitTokens.Palette {
    /// The web `Badge`'s warning, `--orbit-badge-warning` and `-bg` (components/ui/foundation.css, which the
    /// generator does not read).
    static let badgeWarning = Color(light: OrbitTokens.hex(0xFF8800), dark: OrbitTokens.hex(0xC18D35))
    static let badgeWarningBg = Color(light: OrbitTokens.hex(0xFFF7E6), dark: OrbitTokens.hex(0x271F15))
    /// The web `Badge`'s other tones from the same file: default (`--orbit-badge-default-bg`), info
    /// (`--orbit-control-primary` on `--orbit-badge-info-bg`), success (`--orbit-badge-success` and `-bg`) and error
    /// (`--orbit-control-error` and `-bg`).
    static let badgeDefaultBg = Color(light: OrbitTokens.hex(0xF5F5F5), dark: OrbitTokens.hex(0x3C3C3F))
    static let badgeInfo = Color(light: OrbitTokens.hex(0x3370FF), dark: OrbitTokens.hex(0x2E62DC))
    static let badgeInfoBg = Color(light: OrbitTokens.hex(0xF0F7FF), dark: OrbitTokens.hex(0x14192C))
    static let badgeSuccess = Color(light: OrbitTokens.hex(0x2EA121), dark: OrbitTokens.hex(0x399C50))
    static let badgeSuccessBg = Color(light: OrbitTokens.hex(0xD7E0D3), dark: OrbitTokens.hex(0x152119))
    static let badgeError = Color(light: OrbitTokens.hex(0xF54A45), dark: OrbitTokens.hex(0xCF726C))
    static let badgeErrorBg = Color(light: OrbitTokens.hex(0xFFF3F0), dark: OrbitTokens.hex(0x291B1B))
    /// `.session-folder-icon` `color`: Move's indigo (`#5856d6` light, `#7d7aff` dark), not a `:root` custom property.
    static let folderIcon = Color(light: OrbitTokens.hex(0x5856D6), dark: OrbitTokens.hex(0x7D7AFF))
    /// `.composer-box:focus-within` `border-color`: `color-mix(in srgb, var(--text-1) 28%, var(--border))`.
    static let composerBorderFocused = Color(light: OrbitTokens.hex(0xA9ABAF), dark: OrbitTokens.hex(0x68696E))
    /// `.composer-field textarea.orbit-textarea::placeholder`: `--orbit-control-disabled-text` (light) / `--text-4` (dark).
    static let composerPlaceholder = Color(light: Color.black.opacity(0.25), dark: OrbitTokens.Palette.text4)
}

extension OrbitTokens.TypeSize {
    /// `body` 14/22: no rule sets a font-size on body, html or :root; the 14 is what the board measured.
    static let base: CGFloat = 14
    /// Inline `code` in a message: `.md code { font-size: 0.88em }` of the 14 base. An em, which the
    /// generator does not resolve.
    static let inlineCode: CGFloat = 12.3
    /// Monospace tool names, commands, diffs and output (`.chat-tool-row`, `.chat-pre`, `.chat-diff`): 12.5.
    static let mono: CGFloat = 12.5
}

extension OrbitTokens.Space {
    /// A list's inset from the panel's edge: no single web rule sets it.
    /// macOS `List(.plain)` places `SwiftUI.ListTableCellView` inside `NSTableView`'s
    /// `intercellSpacing.width` (17pt → 8pt leading, 9pt trailing) even with `.listRowInsets(EdgeInsets())`.
    static let listInset: CGFloat = 8
    /// Trailing half of macOS `List(.plain)`'s 17pt `intercellSpacing.width` (8pt leading + 9pt trailing).
    static let listTrailingInset: CGFloat = 9
    /// Leading padding inside a `List(.plain)` row so its outer edge lands flush with `sessionColGutter` (12pt)
    /// headers outside the table (`macListHeader`, `macColumnHeader`): `12 - 8 = 4pt`.
    static let listRowPaneLeading: CGFloat = sessionColGutter - listInset
    /// Trailing padding inside a `List(.plain)` row so its outer edge lands flush with `sessionColGutter` (12pt)
    /// headers outside the table: `12 - 9 = 3pt`.
    static let listRowPaneTrailing: CGFloat = sessionColGutter - listTrailingInset
}

extension OrbitTokens.Radius {
    /// A card, a button and a segmented track: the web's components set these in their own library rules.
    static let card: CGFloat = 10
    /// A field, a banner and a segment inside its track: likewise no single web rule.
    static let field: CGFloat = 8
}

extension OrbitTokens.ListRow {
    /// A project row: title, goal, progress. Its height comes from its contents on the web.
    static let projectHeight: CGFloat = 67
}

extension OrbitTokens.Sidebar {
    /// The web's sidebar is fixed width; the Mac's rail is resizable between these.
    static let minWidth: CGFloat = 220
    static let maxWidth: CGFloat = 360
    /// The avatar in `.tp-user-trigger`: no web rule sets the avatar's size.
    static let avatar: CGFloat = 32
}

extension OrbitTokens {
    /// Web `.orbit-menu` tokens (`src/web/src/components/ui/Floating.css` and `foundation.css`):
    /// rounder elevated card (`18pt`) with hairline edge, roomy rows (`38pt` min-height, `10pt` hover pill,
    /// `16pt` leading icons), and inset hairline dividers.
    enum Menu {
        // MARK: Surfaces & Borders
        /// `--orbit-bg-elevated`: elevated menu card surface.
        static let background = Color(light: OrbitTokens.hex(0xFFFFFF), dark: OrbitTokens.hex(0x343437))
        /// `--border-subtle` in light; subtle hairline edge on elevated `#343437` in dark.
        static let border = Color(light: OrbitTokens.hex(0xECEEF1), dark: Color.white.opacity(0.10))
        /// `--orbit-border-split`: inset divider line between menu sections.
        static let separator = Color(light: Color(red: 17 / 255, green: 42 / 255, blue: 80 / 255, opacity: 0.08),
                                     dark: Color(red: 223 / 255, green: 223 / 255, blue: 226 / 255, opacity: 0.09))

        // MARK: Row states
        /// `--orbit-control-hover-bg`: hovered or keyboard-highlighted row fill.
        static let itemHoverBg = Color(light: Color.black.opacity(0.04), dark: Color.white.opacity(0.08))
        /// `--orbit-menu-selected-bg`: selected/checked row resting fill.
        static let itemSelectedBg = Color(light: OrbitTokens.hex(0xF0F7FF), dark: OrbitTokens.hex(0x1D305B))
        /// `--orbit-option-selected-bg`: selected/checked row hovered fill.
        static let itemSelectedHoverBg = Color(light: OrbitTokens.hex(0xD6E8FF), dark: OrbitTokens.hex(0x223D7E))
        /// `--orbit-control-primary` (light) / `--brand` (dark): selected/checked row ink & checkmark.
        static let itemSelectedFg = Color(light: OrbitTokens.hex(0x3370FF), dark: OrbitTokens.hex(0x5B8CFF))
        /// `--orbit-control-error`: destructive row icon & text ink.
        static let dangerFg = Color(light: OrbitTokens.hex(0xF54A45), dark: OrbitTokens.hex(0xCF726C))
        /// `--orbit-control-error-bg`: destructive row hover fill.
        static let dangerHoverBg = Color(light: OrbitTokens.hex(0xFFF3F0), dark: OrbitTokens.hex(0x291B1B))
        /// `--orbit-control-disabled-text`: disabled row ink.
        static let disabledFg = Color(light: Color.black.opacity(0.25), dark: Color.white.opacity(0.25))

        // MARK: Semantic tones (status dots, trailing notes, badges)
        /// `--success`: Connected / healthy status text and Completed row pill ink.
        static let successFg = Color(light: OrbitTokens.hex(0x1A7F37), dark: OrbitTokens.hex(0x4AC26B))
        /// `--success-bg`: Completed row pill fill in the `All` session list.
        static let successBg = Color(light: OrbitTokens.hex(0xE8F6EC),
                                     dark: Color(red: 46 / 255, green: 161 / 255, blue: 33 / 255, opacity: 0.18))
        /// `--error`: Not connected / error status text.
        static let errorFg = Color(light: OrbitTokens.hex(0xCF3B35), dark: OrbitTokens.hex(0xF0837B))
        /// `--warning`: Warning / amber status text.
        static let warningFg = Color(light: OrbitTokens.hex(0xC2710C), dark: OrbitTokens.hex(0xE0A23B))

        // MARK: Geometry (points = web px)
        static let cornerRadius: CGFloat = 18
        static let cardPadding: CGFloat = 8
        static let itemCornerRadius: CGFloat = 10
        static let itemMinHeight: CGFloat = 38
        static let itemCompactMinHeight: CGFloat = 30
        static let itemPaddingV: CGFloat = 7
        static let itemPaddingH: CGFloat = 12
        static let itemGap: CGFloat = 12
        static let iconSlotWidth: CGFloat = 18
        static let checkSlotWidth: CGFloat = 14
        /// `.scope-menu-check`: fixed trailing check slot for quiet choice rows.
        static let scopeCheckSlotWidth: CGFloat = 12
        static let separatorMarginV: CGFloat = 6
        static let separatorMarginH: CGFloat = 12
        static let groupLabelPaddingV: CGFloat = 5
        static let groupLabelPaddingH: CGFloat = 12
        static let statusDotSize: CGFloat = 7
        static let statusDotGap: CGFloat = 5
        static let trailingGap: CGFloat = 16
        static let chevronGap: CGFloat = 8
        static let anchorGap: CGFloat = 4
        static let submenuOverlap: CGFloat = 4
        static let shadowInset: CGFloat = 24
        static let defaultMinWidth: CGFloat = 180
        static let sessionHeaderMinWidth: CGFloat = 240
    }
}
#endif

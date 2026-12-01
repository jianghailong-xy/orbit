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
        /// `--bg-hover`: a row under the pointer.
        static let bgHover = Color(light: OrbitTokens.hex(0xF5F6F7), dark: OrbitTokens.hex(0x343437))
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
        /// `--brand-tint-hover`.
        static let brandTintHover = Color(light: OrbitTokens.hex(0xE1EBFF), dark: Color(red: 91 / 255, green: 140 / 255, blue: 1, opacity: 0.24))
        /// `--warning-solid`: the sidebar's waiting counts.
        static let warningSolid = Color(light: OrbitTokens.hex(0xFA8C16), dark: OrbitTokens.hex(0xE0902B))
        /// `--success-solid`: an online dot.
        static let successSolid = Color(light: OrbitTokens.hex(0x2EA121), dark: OrbitTokens.hex(0x3FB45B))
        /// `--canvas`: the window behind the panel, which the sidebar sits on.
        static let canvas = Color(light: OrbitTokens.hex(0xF4F4F4), dark: OrbitTokens.hex(0x17171A))
    }

    // MARK: TypeSize (points) — the web's px

    enum TypeSize {
        /// `.tp-item`: a sidebar row's label.
        static let sidebarLabel: CGFloat = 14
        /// `.tp-group-name`: a sidebar group's head, semibold.
        static let sidebarGroup: CGFloat = 13
        /// `.tp-brand-name`: the brand row's "Orbit", semibold.
        static let brandName: CGFloat = 18
        /// `.tp-brand-logo`.
        static let brandLogo: CGFloat = 22
        /// `.tp-ico`: a sidebar row's icon.
        static let sidebarIcon: CGFloat = 16
    }

    // MARK: Space (points) — the web's px

    enum Space {
        /// `--panel-gap`: the canvas between the window's edge and the panel.
        static let panelGap: CGFloat = 8
        /// `--pane-gutter` of `.workspace-split`.
        static let paneGutter: CGFloat = 20
        /// `.tp-section`: a sidebar block's side inset.
        static let sidebarInset: CGFloat = 8
        /// `.tp-item`: a sidebar row's inner side padding.
        static let sidebarRowPadding: CGFloat = 8
        /// `.tp-item`: the gap between a row's icon and label.
        static let sidebarRowGap: CGFloat = 10
        /// `.tp-divider`: margins of the line under the fixed rows.
        static let sidebarDividerV: CGFloat = 8
        /// `margin` of `.tp-divider`.
        static let sidebarDividerH: CGFloat = 16
    }

    // MARK: Radius (points) — the web's px

    enum Radius {
        /// `--panel-radius`.
        static let panel: CGFloat = 12
        /// `.tp-item`: a sidebar row's selection.
        static let row: CGFloat = 6
    }

    // MARK: Sidebar (points) — the web's px

    enum Sidebar {
        /// `.tp-item`.
        static let rowHeight: CGFloat = 36
        /// `.tp-group-head`.
        static let groupHeadHeight: CGFloat = 32
        /// `.tp-brand`.
        static let brandHeight: CGFloat = 52
        /// `.tp-user-trigger`.
        static let accountHeight: CGFloat = 44
    }

    // END GENERATED

    fileprivate static func hex(_ value: UInt32) -> Color {
        Color(red: Double((value >> 16) & 0xFF) / 255,
              green: Double((value >> 8) & 0xFF) / 255,
              blue: Double(value & 0xFF) / 255)
    }
}

// MARK: - Mac-only values (hand-written; scripts/gen-mac-tokens.mjs --check ignores everything below)
// These have no variable or single rule in index.css to read from: sizes the board measured on the
// built web, or values the web composes from several rules.

extension OrbitTokens.TypeSize {
    /// `body`: 14/22.
    static let base: CGFloat = 14
    /// A list row's title (session, task, project, watch rows).
    static let listTitle: CGFloat = 14
    /// A list row's second line, grey.
    static let listSubtitle: CGFloat = 13
    /// Glance metadata: times, counts, badges.
    static let meta: CGFloat = 12
    /// A page's title in its header (`All tasks`, `Projects`, `Drive`): semibold.
    static let pageTitle: CGFloat = 20
    /// A column's or a session's header (a session's title, a workspace's name): semibold.
    static let header: CGFloat = 17
    /// The composer's field.
    static let composer: CGFloat = 15
    /// Inline `code` in a message: `.md code { font-size: 0.88em }` of the 14 base.
    static let inlineCode: CGFloat = 12.3
    /// A sidebar row's shortcut hint (⌘P, ⌘1).
    static let shortcutHint: CGFloat = 12
}

extension OrbitTokens.Space {
    /// A list row's padding (session rows: 6×8).
    static let listRowV: CGFloat = 6
    static let listRowH: CGFloat = 8
    /// A list's inset from the panel's edge.
    static let listInset: CGFloat = 8
}

extension OrbitTokens.Radius {
    /// A status pill.
    static let pill: CGFloat = 10
    /// The composer's box.
    static let composer: CGFloat = 24
    /// An inline code chip.
    static let inlineCode: CGFloat = 4
}

extension OrbitTokens.Sidebar {
    /// The rail's width as the web draws it at 1100.
    static let width: CGFloat = 280
    static let minWidth: CGFloat = 220
    static let maxWidth: CGFloat = 360
    /// The avatar in `.tp-user-trigger`.
    static let avatar: CGFloat = 32
}

extension OrbitTokens {
    enum ListRow {
        /// A session row: title and preview.
        static let sessionHeight: CGFloat = 64
        /// A task row (one line in the web's table).
        static let taskHeight: CGFloat = 44
        /// A project row: title, goal, progress.
        static let projectHeight: CGFloat = 67
    }
}
#endif

import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
#endif

// The shared type ramp for both clients. Views reference these semantic tokens instead of bare
// `.system(size:)` / raw text styles, so one table owns every font decision and the two platforms
// can diverge where their conventions do:
//
//   • iOS values are all *semantic* text styles (body/subheadline/footnote/…), so every token
//     tracks Dynamic Type for free. iOS body is 17pt — the pre-token ramp was inherited from the
//     macOS design (fixed 11–14pt) and read one to two sizes too small on iPhone.
//   • macOS values pin (approximately) the pre-token look: body 14 at actual size. macOS has no
//     user-facing Dynamic Type; its tokens are computed instead, each size times the app's text
//     size (`OrbitTextScale`, View ▸ Bigger/Smaller, ⌘+ ⌘−), so a new macOS token is a `static var`
//     through `OrbitTextScale.points` too. Glyphs in fixed containers and the micro chips below stay
//     put, as they do under Dynamic Type. A few call sites moved ±1pt where the old ramp was
//     internally inconsistent; anything larger is called out in the PR.
//
// Token            role                                              iOS (semantic → pt)   macOS
// orbitProse       transcript prose: assistant/user/approval text    .callout     16       14
// orbitProseAside  secondary long-form: thinking, tool-card md       .subheadline 15       13
// orbitHeading(n)  markdown heading ramp h1–h4                       22/20/17/17           18/16.5/15/14
// orbitTableCell   markdown table cells                              .subheadline 15       13
// orbitControl     text inputs: composer field, approval free-text   .body        17       14
// orbitSubtext     one-line content previews (sticky question)       .subheadline 15       13
// orbitListSubtitle list second lines, composer footer controls      .subheadline 15       13
// orbitListTitle   list row titles (macOS only)                      —                     14
// orbitPageTitle   a page's header title (macOS only)                —                     20 semi
// orbitHeader      a column's / session's header (macOS only)        —                     17 semi
// orbitBriefHeadline a Brief row's headline (macOS only)             —                     19 semi
// orbitComposer    the composer's field (macOS only)                 —                     15
// orbitInlineCode  inline `code` on its chip (macOS only)            —                     12.3 mono
// orbitBilingual*  bilingual English original strong / inline code   13 med / 11 mono      12.5 med / 11 mono
// orbitSidebar*    the sidebar's labels, heads, brand (macOS only)   —                     14/13/18
// orbitStepLive*   in-flight step head under StepsRowView (macOS)    —                     13.5 / 13.5 mono
// orbitLabel       small UI labels/buttons: Show more, banners       .footnote    13       12
// orbitMono        tool names, code, output, commands, paths, branch .footnote    13 mono  12.5 mono
// orbitMonoCompact live step command, mono tool summary (macOS only) —                     12 mono
// orbitDiffLine    diff body lines                                   .caption     12 mono  12.5 mono
// orbitMonoFine    diff gutters/gaps, tool meta & live mono          .caption2    11 mono  11 mono
// orbitCode        a one-time code to type elsewhere (device sign-in) .title2      22 mono  20 mono
// orbitSectionLabel tracked-out micro headers (OUTPUT / ERROR)       .caption2    11       10.5
// orbitMeta        glance metadata: timestamps, badges, chevrons     .caption2    11       12
// orbitTag(size)   a tag a step under orbitMeta (over limit)         scaled 10             9
// orbitGlyph       row-scale icons: status glyphs, + button, avatar  .subheadline 15       15
// orbitHeroGlyph   decorative hero/brand glyphs (login logo)         44 (static)           44
// orbitGraphTitle  a task-graph mark's title (fixed-size box)        12 semi (static)      12 semi
// orbitGraphMeta   a task-graph mark's status line, fold legend      10.5 (static)         10.5
// orbitFigure      a machine page Resources tile's reading (`38`)    .title semi  28       28 semi
// orbitFigureUnit  the `%` beside it                                 .callout med 16       16 med
// orbitHeroFigure  a single-value sheet's centerpiece numeral        56 bold (static)      44 bold
// orbitProjectTitle, …CardTitle      the project page (macOS only)   —                     33/16 semi
// orbitNote/Fine/Badge  the web's 12.5/11.5/11 (macOS only)          —                     12.5/11.5/11
// orbitBatchLabel  a Batches row's label (macOS only)               —                     12.5 mono
// orbitCountFigure the menu bar card's waiting count (macOS only)    —                     22 bold
// orbitTooltipText(Mono) the hover tooltip's text (macOS only)       —                     OrbitTooltipMetrics 14 / 12.5 mono
// orbitViewer*Glyph the Drive viewer's fixed-button glyphs (macOS)   —                     44/15 semi/16 semi/15 (static)
// orbitSchedule*   the Scheduled page and run column (macOS only)   —                     12–19 at the web's sizes (static)
// orbitMachineBadge, orbitSignInNote  Settings badge, sign-in note  —                     12/12 (static)
// orbitMark(side) the letter on an account's or a member's mark    0.47 of the mark's side, on both platforms
// orbitPip … orbitChipLabel  micro marks and chips (both, static)    8/9/9.5/10/10.5/11/11.5 on both platforms
//
// Rule of thumb when adding UI: reading text → prose family; tappable words → orbitLabel or
// larger; monospaced content → the mono family; only true glance-metadata may use orbitMeta.
// Bare `system(size:)` in views fails CI (client.yml `font-tokens`) — this file is the one
// place fixed sizes may live.
extension Font {
    /// The letter on an account's or a person's mark, by the mark's side: the mark is a fixed size, so its letter is too.
    static func orbitMark(_ side: CGFloat) -> Font { .system(size: side * 0.47, weight: .semibold) }

    #if os(iOS)
    static let orbitProse: Font = .callout
    static let orbitProseAside: Font = .subheadline
    /// Softened `**bold**` inside bilingual English originals (500 medium so secondary lines stay quiet under prose).
    static let orbitBilingualStrong: Font = .footnote.weight(.medium)
    /// Inline `code` inside a bilingual English original (~0.85× of 13pt footnote, tracking Dynamic Type).
    static let orbitBilingualInlineCode: Font = .system(.caption2, design: .monospaced)
    static let orbitTableCell: Font = .subheadline
    static let orbitControl: Font = .body
    static let orbitSubtext: Font = .subheadline
    static let orbitListSubtitle: Font = .subheadline
    static let orbitLabel: Font = .footnote
    static let orbitMono: Font = .system(.footnote, design: .monospaced)
    static let orbitDiffLine: Font = .system(.caption, design: .monospaced)
    static let orbitMonoFine: Font = .system(.caption2, design: .monospaced)
    static let orbitCode: Font = .system(.title2, design: .monospaced).weight(.semibold)
    static let orbitSectionLabel: Font = .caption2
    static let orbitMeta: Font = .caption2
    /// A row's one quiet line under its title (a held task's): 11pt.
    static let orbitRowNote: Font = .caption2
    static let orbitGlyph: Font = .subheadline
    // Deliberately Dynamic-Type-static: a brand mark, not text (its container doesn't scale).
    static let orbitHeroGlyph: Font = .system(size: 44)
    // Static too: a task-graph mark is a box laid out to the point, and the drawing scales as a
    // whole (fit to width, pinch in full screen) rather than one mark's words growing out of it.
    static let orbitGraphTitle: Font = .system(size: 12, weight: .semibold)
    static let orbitGraphMeta: Font = .system(size: 10.5)
    static let orbitFigure: Font = .title.weight(.semibold)
    static let orbitFigureUnit: Font = .callout.weight(.medium)
    /// Centerpiece numeral in a single-value adjustment sheet (Max Concurrent).
    static let orbitHeroFigure: Font = .system(size: 56, weight: .bold)

    static func orbitHeading(_ level: Int) -> Font {
        // 22 / 20 / 17 semibold over 16pt .callout prose (1.375 / 1.25 / 1.06×, closely mirroring web's em ramp).
        switch level {
        case 1:  return .title2      // 22
        case 2:  return .title3      // 20
        default: return .headline    // 17 semibold
        }
    }
    #else
    static var orbitProse: Font { .system(size: OrbitTextScale.points(14)) }
    /// Softened `**bold**` inside transcript prose (600 semibold instead of heavy 700 bold, matching web's calmer weight).
    static var orbitProseStrong: Font { .system(size: OrbitTextScale.points(14), weight: .semibold) }
    /// `**bold**` inside bilingual English originals: semibold, as prose maps web's `<strong>`.
    static var orbitBilingualStrong: Font { .system(size: OrbitTextScale.points(12.5), weight: .semibold) }
    /// Secondary long-form in transcript (`.chat-think-body .md`, `.chat-think-stream`, `.chat-tool-prompt`): 13.
    static var orbitProseAside: Font { .system(size: OrbitTextScale.points(13)) }
    static var orbitTableCell: Font { .system(size: OrbitTextScale.points(13)) }
    /// `**bold**` inside a table cell: web's `<strong>` (700 bold) at 13pt, contrasting crisply against
    /// semibold (600) headers and regular body text.
    static var orbitTableCellStrong: Font { .system(size: OrbitTextScale.points(13), weight: .semibold) }
    static var orbitControl: Font { .system(size: OrbitTextScale.points(14)) }
    static var orbitSubtext: Font { .system(size: OrbitTextScale.points(13)) }
    // The web's ramp from here (board docs/mocks/macos-web-alignment, Shared foundation: Type ramp); the sizes are
    // OrbitTokens.TypeSize's, read from index.css.
    static var orbitListSubtitle: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.listSubtitle)) }
    /// A list row's title (session, task, project and watch rows): 14.
    static var orbitListTitle: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.listTitle)) }
    /// A page's title in its header ("All tasks", "Projects"): 20 semibold.
    static var orbitPageTitle: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.pageTitle), weight: .semibold) }
    /// A column's or a session's header (a workspace's name, a session's title): 17 semibold.
    static var orbitHeader: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.header), weight: .semibold) }
    /// A Brief row's headline: 19 semibold.
    static var orbitBriefHeadline: Font { .system(size: OrbitTextScale.points(19), weight: .semibold) }
    /// The composer's field: 15 (`.composer-input`).
    static var orbitComposer: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.composer)) }
    /// Inline `code` in a message, on its chip: 12.3 mono (`.md code`).
    static var orbitInlineCode: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), design: .monospaced) }
    /// Inline `code` inside `**bold**` prose: medium mono rather than heavy SF Mono Bold.
    static var orbitInlineCodeMedium: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), weight: .medium, design: .monospaced) }
    /// Inline `code` inside a bilingual original (`.chat-bilingual-original .md code`): 0.88em of 12.5.
    static var orbitBilingualInlineCode: Font { .system(size: OrbitTextScale.points(11), design: .monospaced) }
    /// Inline file reference chip in prose (`.chat-file`): 12 regular.
    static var orbitFileChip: Font { .system(size: OrbitTextScale.points(12)) }
    /// Inline file reference chip inside a bilingual original: 11.5 regular.
    static var orbitBilingualFileChip: Font { .system(size: OrbitTextScale.points(11.5)) }
    /// Fenced code block body (`.md pre code`): 12.5 mono.
    static var orbitCodeBlock: Font { .system(size: OrbitTextScale.points(12.5), design: .monospaced) }
    /// The sidebar: a row's label, a group's head, the brand row, a row's icon and its shortcut hint.
    static var orbitSidebarLabel: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.sidebarLabel)) }
    static var orbitSidebarGroup: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.sidebarGroup), weight: .semibold) }
    static var orbitBrandName: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.brandName), weight: .semibold) }
    static var orbitBrandLogo: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.brandLogo)) }
    /// The sidebar's `[🔍]` and the window bar's `[◧]` beside the traffic lights: window chrome, so it keeps its size at every text size.
    static let orbitChromeGlyph: Font = .system(size: OrbitTokens.TypeSize.sidebarIcon)
    /// The window bar's status pill copy. Window chrome, so it keeps its size at every text size, as the glyphs do.
    static let orbitChromeLabel: Font = .system(size: 12, weight: .medium)
    static var orbitSidebarIcon: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.sidebarIcon)) }
    static var orbitShortcutHint: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.shortcutHint)) }
    /// A page's large head inside the panel (Scheduled's title and count): 30 bold.
    static var orbitDisplayTitle: Font { .system(size: OrbitTextScale.points(30), weight: .bold) }
    /// Drive's Trash on the Mac: a row's disclosure chevron, its file or folder glyph, and the empty page's.
    static var orbitDisclosure: Font { .system(size: OrbitTextScale.points(10)) }
    static var orbitFileGlyph: Font { .system(size: OrbitTextScale.points(16)) }
    static var orbitEmptyGlyph: Font { .system(size: OrbitTextScale.points(32)) }
    /// A Settings page's title (General, Profile): 22 semibold.
    static var orbitSettingsTitle: Font { .system(size: OrbitTextScale.points(22), weight: .semibold) }
    /// A machine's name on its page: 24 semibold.
    static var orbitMachineName: Font { .system(size: OrbitTextScale.points(24), weight: .semibold) }
    /// A card's small caps label (Following's WATCHING, PROGRESS): 11 semibold.
    static var orbitCaps: Font { .system(size: OrbitTextScale.points(11), weight: .semibold) }
    /// A watch card's target kind tag (`.watch-target-kind`): 10 semibold.
    static var orbitTargetKind: Font { .system(size: OrbitTextScale.points(10), weight: .semibold) }
    static var orbitLabel: Font { .system(size: OrbitTextScale.points(12)) }
    /// The quiet line at the foot of a question card's part (`.dag-approval-foot`): 11.5.
    static var orbitCardFoot: Font { .system(size: OrbitTextScale.points(11.5)) }
    /// A card's title on a page body (the wiki home's category card): 15 semibold. The tree's fine chevron and a row's
    /// trailing chevron.
    static var orbitCardTitle: Font { .system(size: OrbitTextScale.points(15), weight: .semibold) }
    static var orbitChevronFine: Font { .system(size: OrbitTextScale.points(9), weight: .semibold) }
    static var orbitChevron: Font { .system(size: OrbitTextScale.points(11), weight: .medium) }
    /// In-flight step head under `StepsRowView` (`.chat-steps-live`): 13.5 regular / 13.5 mono.
    static var orbitStepLive: Font { .system(size: OrbitTextScale.points(13.5)) }
    static var orbitStepLiveMono: Font { .system(size: OrbitTextScale.points(13.5), design: .monospaced) }
    /// Tool names, commands, output, paths (`.chat-tool-row`, `.chat-pre`): 12.5 mono.
    static var orbitMono: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.mono), design: .monospaced) }
    /// Live step command and mono tool summary (`.chat-steps-live-cmd`, `.chat-tool-summary.mono`): 12 mono.
    static var orbitMonoCompact: Font { .system(size: OrbitTextScale.points(12), design: .monospaced) }
    /// Diff body lines (`.chat-diff`): 12.5 mono.
    static var orbitDiffLine: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.mono), design: .monospaced) }
    /// Diff line numbers, tool meta pills, subagent live activity (`.diff-ln`, `.chat-tool-meta`, `.chat-tool-live`): 11 mono.
    static var orbitMonoFine: Font { .system(size: OrbitTextScale.points(11), design: .monospaced) }
    static var orbitCode: Font { .system(size: OrbitTextScale.points(20), weight: .semibold, design: .monospaced) }
    /// Tracked-out micro headers like `OUTPUT` / `ERROR` (`.chat-result-label`): 10.5.
    static var orbitSectionLabel: Font { .system(size: OrbitTextScale.points(10.5)) }
    static var orbitMeta: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.meta)) }
    /// A row's one quiet line under its title (a held task's): 11pt.
    static var orbitRowNote: Font { .system(size: OrbitTextScale.points(11)) }
    static var orbitGlyph: Font { .system(size: OrbitTextScale.points(15)) }
    /// The composer toolbar's `+` icon (`.composer-attach-btn`, 16px `PlusOutlined`): light stroke matching web.
    static var orbitComposerPlus: Font { .system(size: OrbitTextScale.points(16), weight: .light) }
    static var orbitHeroGlyph: Font { .system(size: OrbitTextScale.points(44)) }
    static var orbitGraphTitle: Font { .system(size: OrbitTextScale.points(12), weight: .semibold) }
    static var orbitGraphMeta: Font { .system(size: OrbitTextScale.points(10.5)) }
    static var orbitFigure: Font { .system(size: OrbitTextScale.points(28), weight: .semibold) }
    static var orbitFigureUnit: Font { .system(size: OrbitTextScale.points(16), weight: .medium) }
    /// Centerpiece numeral in a single-value adjustment sheet (Max Concurrent).
    static var orbitHeroFigure: Font { .system(size: OrbitTextScale.points(44), weight: .bold) }
    /// Settings → Sandboxes monthly core-hours hero figure and unit (`.sandbox-hero-figure`, `.sandbox-hero-unit`): 34 semi / 15.
    static var orbitSandboxHeroFigure: Font { .system(size: OrbitTextScale.points(34), weight: .semibold) }
    static var orbitSandboxHeroUnit: Font { .system(size: OrbitTextScale.points(15)) }
    // The web's Projects, project and Tasks pages (index.css sizes).
    /// A project page's title (`.project-detail-identity .page-title`): 33 at the Mac's widths.
    static var orbitProjectTitle: Font { .system(size: OrbitTextScale.points(33), weight: .semibold) }
    /// A card's own title (Work overview, Coordinator, Open items): 16 semibold.
    static var orbitProjectCardTitle: Font { .system(size: OrbitTextScale.points(16), weight: .semibold) }
    /// A row's goal, a scope note, a group head: 12.5.
    static var orbitNote: Font { .system(size: OrbitTextScale.points(12.5)) }
    /// A group's note, a meter's figures: 11.5.
    static var orbitFine: Font { .system(size: OrbitTextScale.points(11.5)) }
    /// A batch's label on the Tasks page's Batches table (`.batch-name`): 12.5 monospaced.
    static var orbitBatchLabel: Font { .system(size: OrbitTextScale.points(12.5), design: .monospaced) }
    /// A row's badge and its task count: 11.
    static var orbitBadge: Font { .system(size: OrbitTextScale.points(11)) }
    // Web `.orbit-menu` type ramp (`Floating.css` & `index.css`): 15pt labels, 16pt icons, 13pt trailing values.
    static var orbitMenuItem: Font { .system(size: OrbitTextScale.points(15)) }
    static var orbitMenuIcon: Font { .system(size: OrbitTextScale.points(16), weight: .regular) }
    static var orbitMenuTrailing: Font { .system(size: OrbitTextScale.points(13)) }
    static var orbitMenuChevron: Font { .system(size: OrbitTextScale.points(12), weight: .regular) }
    static var orbitMenuCheck: Font { .system(size: OrbitTextScale.points(13), weight: .semibold) }
    static var orbitMenuGroupLabel: Font { .system(size: OrbitTextScale.points(12.5)) }
    static var orbitMenuSubtitle: Font { .system(size: OrbitTextScale.points(12)) }
    /// `.session-scope-menu .anticon`: compact 10pt disclosure chevron beside the view label.
    static var orbitScopeChevron: Font { .system(size: OrbitTextScale.points(10), weight: .regular) }
    /// `.session-completed-mark`: Completed pill beside a completed session's title in `All`.
    static var orbitCompletedMark: Font { .system(size: OrbitTextScale.points(10), weight: .semibold) }
    static var orbitCompletedMarkIcon: Font { .system(size: OrbitTextScale.points(9), weight: .semibold) }
    // The web's desktop Wiki typography (index.css `.wk-*` sizes, macOS only).
    /// Directory column row label (`.wk-toc-item`): 13.5.
    static var orbitWikiTocLabel: Font { .system(size: OrbitTextScale.points(13.5)) }
    /// Directory column icon (`.wk-toc-item .tp-ico`): 15.
    static var orbitWikiTocIcon: Font { .system(size: OrbitTextScale.points(15)) }
    /// Directory column section/subtopic row (`.wk-toc-item.sec`, `.wk-toc-item.sub`): 12.5.
    static var orbitWikiTocSub: Font { .system(size: OrbitTextScale.points(12.5)) }
    /// Directory column document/category number (`.wk-toc-item .no`): 12 mono.
    static var orbitWikiTocNum: Font { .system(size: OrbitTextScale.points(12), design: .monospaced) }
    /// Document & plan row number (`.wk-pl-doc > .no`, `.wk-pl-cat-h .no`): 12.5 semibold mono.
    static var orbitWikiRowNum: Font { .system(size: OrbitTextScale.points(12.5), weight: .semibold, design: .monospaced) }
    /// Category header number on Home (`.wk-home .wk-pl-cat-h .no`): 13 semibold mono.
    static var orbitWikiCatNum: Font { .system(size: OrbitTextScale.points(13), weight: .semibold, design: .monospaced) }
    /// Reading page large title (`.wk-art-page .t-title`, `.wk-pl-titlerow .t-title`): 30 semibold.
    static var orbitWikiDocTitle: Font { .system(size: OrbitTextScale.points(30), weight: .semibold) }
    /// Reading page section heading (`.wk-art h2`): 20 semibold.
    static var orbitWikiSectionHeading: Font { .system(size: OrbitTextScale.points(20), weight: .semibold) }
    /// Reading page browse/index group heading (`.wk-browse-cat > h2`, `.wk-az-g > h2`): 18 semibold.
    static var orbitWikiGroupHeading: Font { .system(size: OrbitTextScale.points(18), weight: .semibold) }
    /// Reading page subheading (`.wk-dc-body h3`): 16 semibold.
    static var orbitWikiSubHeading: Font { .system(size: OrbitTextScale.points(16), weight: .semibold) }
    /// Reading page body prose (`.wk-art`): 15.5.
    static var orbitWikiProse: Font { .system(size: OrbitTextScale.points(15.5)) }
    /// Reading page inline code block (`.wk-dc-code`): 13 mono.
    static var orbitWikiCode: Font { .system(size: OrbitTextScale.points(13), design: .monospaced) }
    /// Entry/Run drawer title (`.wk-drawer .tdp-title`): 18 semibold.
    static var orbitWikiDrawerTitle: Font { .system(size: OrbitTextScale.points(18), weight: .semibold) }
    /// The menu bar card's waiting count (`MenuBarContent`): 22 bold.
    static var orbitCountFigure: Font { .system(size: OrbitTextScale.points(22), weight: .bold) }
    /// The hover tooltip's text and its monospaced variant. The sizes are the layout's
    /// (`OrbitTooltipMetrics`), which also measures the bubble, so the two can't drift apart.
    static let orbitTooltipText: Font = .system(size: OrbitTooltipMetrics.fontSize)
    static let orbitTooltipTextMono: Font = .system(size: OrbitTooltipMetrics.monoFontSize, design: .monospaced)
    /// The Drive file viewer's glyphs in their fixed buttons (`DriveViews`):
    /// the close ✕ 15 semibold, the previous/next chevrons 16 semibold, a pill button's icon 15. Fixed-container
    /// glyphs, so they stay put under the text size like `orbitControlGlyph`.
    static let orbitViewerCloseGlyph: Font = .system(size: 15, weight: .semibold)
    static let orbitViewerStepGlyph: Font = .system(size: 16, weight: .semibold)
    static let orbitViewerPillGlyph: Font = .system(size: 15)
    /// The Scheduled page and its run column, at the web's Scheduled.css sizes (`ScheduledPage`,
    /// `ScheduledMacColumn`): fixed sizes, as those pages drew them.
    /// The run column's title (`.sched-run-pane-head`): 17 bold.
    static let orbitScheduleColumnTitle: Font = .system(size: 17, weight: .bold)
    /// The run column's head links: 13 medium.
    static let orbitScheduleColumnLink: Font = .system(size: 13, weight: .medium)
    /// The detail panel's title: 19 bold.
    static let orbitScheduleDetailTitle: Font = .system(size: 19, weight: .bold)
    /// A big figure in the detail panel: 18 bold.
    static let orbitScheduleBig: Font = .system(size: 18, weight: .bold)
    /// A run's title in the column: 15 semibold.
    static let orbitScheduleRunTitle: Font = .system(size: 15, weight: .semibold)
    /// A small door's title, a run's reason: 14.
    static let orbitScheduleProse: Font = .system(size: 14)
    /// A block's body, the last line, the not-started tail: 13.5.
    static let orbitScheduleBody: Font = .system(size: 13.5)
    /// An error line, the ⋯ glyph: 13.
    static let orbitScheduleSmall: Font = .system(size: 13)
    /// The meta line under a title: 12.5.
    static let orbitScheduleMeta: Font = .system(size: 12.5)
    /// A block's label: 12; a section head: 12 semibold.
    static let orbitScheduleLabel: Font = .system(size: 12)
    static let orbitScheduleSection: Font = .system(size: 12, weight: .semibold)
    /// The web's `Badge` in Settings (`SettingsMacMachineBadge`): 12.
    static let orbitMachineBadge: Font = .system(size: 12)
    /// The note under a Profile sign-in method row (`SettingsMacCorePages`): 12.
    static let orbitSignInNote: Font = .system(size: 12)

    static func orbitHeading(_ level: Int) -> Font {
        // Matches web `.md h1–h4` (1.3em / 1.18em / 1.05em / 1em of 14px = 18.2 / 16.5 / 14.7 / 14).
        switch level {
        case 1:  return .system(size: OrbitTextScale.points(18))
        case 2:  return .system(size: OrbitTextScale.points(16.5))
        case 3:  return .system(size: OrbitTextScale.points(15))
        default: return .system(size: OrbitTextScale.points(14))
        }
    }

    /// Inline `code` inside a Markdown heading: 0.88em of `orbitHeading(level)`, matching web `.md code`.
    static func orbitHeadingInlineCode(_ level: Int) -> Font {
        switch level {
        case 1:  return .system(size: OrbitTextScale.points(16), design: .monospaced)
        case 2:  return .system(size: OrbitTextScale.points(14.5), design: .monospaced)
        case 3:  return .system(size: OrbitTextScale.points(13), design: .monospaced)
        default: return .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), design: .monospaced)
        }
    }
    #endif
}

#if os(macOS)
/// Concrete AppKit font twins of the macOS prose and Wiki reading tokens above, used by
/// `SelectableText` / `MacAttributedSelectableText` (`NSTextView`) so multi-line selectable prose
/// uses the exact same type ramp as SwiftUI `Text`.
extension NSFont {
    static var orbitProse: NSFont { .systemFont(ofSize: OrbitTextScale.points(14)) }
    static var orbitProseStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(14), weight: .semibold) }
    static var orbitProseAside: NSFont { .systemFont(ofSize: OrbitTextScale.points(13)) }
    static var orbitProseAsideStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(13), weight: .semibold) }
    static var orbitTableCellStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(13), weight: .semibold) }
    static var orbitLabel: NSFont { .systemFont(ofSize: OrbitTextScale.points(12)) }
    static var orbitLabelStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(12), weight: .semibold) }
    static var orbitBilingual: NSFont { .systemFont(ofSize: OrbitTextScale.points(12.5)) }
    static var orbitBilingualStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(12.5), weight: .semibold) }
    static var orbitInlineCode: NSFont { .monospacedSystemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), weight: .regular) }
    static var orbitInlineCodeMedium: NSFont { .monospacedSystemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), weight: .medium) }
    static var orbitCodeBlock: NSFont { .monospacedSystemFont(ofSize: OrbitTextScale.points(12.5), weight: .regular) }
    static var orbitBilingualInlineCode: NSFont { .monospacedSystemFont(ofSize: OrbitTextScale.points(11), weight: .regular) }
    static var orbitFileChip: NSFont { .systemFont(ofSize: OrbitTextScale.points(12)) }
    static var orbitBilingualFileChip: NSFont { .systemFont(ofSize: OrbitTextScale.points(11.5)) }
    static var orbitMeta: NSFont { .systemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.meta)) }
    static var orbitBadge: NSFont { .systemFont(ofSize: OrbitTextScale.points(11)) }
    static var orbitBadgeSemibold: NSFont { .systemFont(ofSize: OrbitTextScale.points(11), weight: .semibold) }
    static var orbitWikiProse: NSFont { .systemFont(ofSize: OrbitTextScale.points(15.5)) }
    static var orbitWikiProseStrong: NSFont { .systemFont(ofSize: OrbitTextScale.points(15.5), weight: .semibold) }
    static var orbitWikiSubHeading: NSFont { .systemFont(ofSize: OrbitTextScale.points(16), weight: .semibold) }
    static var orbitWikiSectionHeading: NSFont { .systemFont(ofSize: OrbitTextScale.points(20), weight: .semibold) }
    static var orbitWikiCode: NSFont { .monospacedSystemFont(ofSize: OrbitTextScale.points(13), weight: .regular) }

    static func orbitHeading(_ level: Int, weight: NSFont.Weight = .semibold) -> NSFont {
        switch level {
        case 1:  return .systemFont(ofSize: OrbitTextScale.points(18), weight: weight)
        case 2:  return .systemFont(ofSize: OrbitTextScale.points(16.5), weight: weight)
        case 3:  return .systemFont(ofSize: OrbitTextScale.points(15), weight: weight)
        default: return .systemFont(ofSize: OrbitTextScale.points(14), weight: weight)
        }
    }

    static func orbitHeadingInlineCode(_ level: Int) -> NSFont {
        switch level {
        case 1:  return .monospacedSystemFont(ofSize: OrbitTextScale.points(16), weight: .regular)
        case 2:  return .monospacedSystemFont(ofSize: OrbitTextScale.points(14.5), weight: .regular)
        case 3:  return .monospacedSystemFont(ofSize: OrbitTextScale.points(13), weight: .regular)
        default: return .monospacedSystemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.inlineCode), weight: .regular)
        }
    }

    func withItalic() -> NSFont {
        NSFontManager.shared.convert(self, toHaveTrait: .italicFontMask)
    }

    func withMonospacedDigits() -> NSFont {
        NSFont.monospacedDigitSystemFont(ofSize: pointSize, weight: .regular)
    }
}
#endif

extension Font {
    /// A tag a step smaller than the `orbitMeta` line it sits on (a turn's "N over limit"). The view
    /// scales `size` with Dynamic Type itself (`@ScaledMetric`), so the fixed size has to live here.
    static func orbitTag(_ size: CGFloat) -> Font { .system(size: size) }

    /// The Orbit `>_` mark inside an agent avatar — monospaced, scaled to the avatar diameter. A
    /// brand glyph (not text), so it stays Dynamic-Type-static like `orbitHeroGlyph`. Identical on
    /// both platforms (the avatar owns the size), so it lives outside the forked table above.
    static func orbitAgentGlyph(_ diameter: CGFloat) -> Font {
        .system(size: diameter * 0.4, weight: .bold, design: .monospaced)
    }

    /// A control-affordance glyph sized for a fixed disc (e.g. the transcript scroll-to-bottom
    /// arrow). Like `orbitHeroGlyph`, it's a mark in a fixed-size container, not text, so it stays
    /// Dynamic-Type-static — a scaling glyph would overflow the disc. Identical on both platforms.
    /// `.medium`, not hairline `.regular`: an SF Symbol stroke reads thinner than web's filled
    /// `ArrowDownOutlined` at the same 15px, and the thin version looked faint on a solid disc.
    static let orbitControlGlyph: Font = .system(size: 15, weight: .medium)

    /// The floating disc's jump arrow scaled to a smaller disc (the wiki chat's), a fixed-container
    /// glyph like it.
    static let orbitBarGlyph: Font = .system(size: 13, weight: .semibold)

    /// The machine glyph in a register link's 60pt tile (`AddRunnerSheet`; web `.enroll-mark`), a
    /// fixed-container glyph like the jump disc's.
    static let orbitTileGlyph: Font = .system(size: 26)

    /// The arrow in the composer's 32pt send disc (macOS and iOS; web `.composer-send`), a fixed-container glyph like the
    /// jump disc's.
    static let orbitSendGlyph: Font = .system(size: 15, weight: .semibold)

    /// The glyph inside the compact drawer's 44pt circular buttons (search, Settings). Same
    /// fixed-container rationale as `orbitControlGlyph`, but tuned to that larger disc: at 15pt
    /// semibold the mark covered only ~36% of the diameter and read small and heavy, where the
    /// ChatGPT chrome it mirrors runs ~45% on a fine stroke. 19pt regular matches that proportion.
    static let orbitDiscGlyph: Font = .system(size: 19, weight: .regular)

    /// The glyph in a session row's 47pt swipe circle (iOS 26, `RowSwipeActions`). Matched against
    /// the system's own swipe buttons on an iOS 26.5 simulator: at 18pt the checkmark circle, pin and
    /// trash come out within half a point of theirs (19pt drew them a point and a half larger).
    static let orbitSwipeGlyph: Font = .system(size: 18, weight: .regular)

    /// The mark inside the wiki chat's round button (docs/wiki-chat-design.md §3): a fixed disc of 56 on a phone and
    /// 52 elsewhere, so — like `orbitAgentGlyph` in an avatar — a Dynamic-Type-static mark scaled to the disc.
    static func orbitFabGlyph(_ diameter: CGFloat) -> Font {
        .system(size: diameter * 0.4, weight: .semibold)
    }

    /// The round button's amber number and green check, in their fixed 20pt badge.
    static let orbitFabBadge: Font = .system(size: 12, weight: .bold)

    // Micro marks and chips: a glyph or word inside a fixed small pill, badge or box (a landing
    // receipt's stage chips, a file thumbnail's kind badge, the Wrap pill). Their container doesn't
    // scale, so — like the glyphs above — they are Dynamic-Type-static and identical on both
    // platforms. Call sites add the weight (`.orbitMicro.weight(.bold)`).
    /// A decorative pip beside a label (a receipt's purple diamond): 8.
    static let orbitPip: Font = .system(size: 8)
    /// A micro badge's word or glyph (AGENT, a stage arrow, a check in a pip): 9.
    static let orbitMicro: Font = .system(size: 9)
    /// A file thumbnail's kind badge, the menu bar's pills: 9.5.
    static let orbitMicroBadge: Font = .system(size: 9.5)
    /// A small chip's label (a receipt step's SHELL/GITHUB tag, a kicker's or folder row's chevron): 10.
    static let orbitMicroLabel: Font = .system(size: 10)
    /// The glyph in a toolbar pill (the output viewer's Wrap): 10.5.
    static let orbitPillGlyph: Font = .system(size: 10.5)
    /// A glyph in a small fixed box (the `+` in a 22pt add-agent square): 11.
    static let orbitSmallGlyph: Font = .system(size: 11)
    /// A chip's label or glyph (web `.chat-tool-tag`, the output viewer's find pill): 11.5.
    static let orbitChipLabel: Font = .system(size: 11.5)
}

/// Additive line leading (points on top of the font's own line height) for transcript prose.
/// Forked because macOS runs 14pt body while iOS runs 16pt `.callout` (Dynamic Type), and CJK
/// wants slightly more leading than Latin. Referenced by MarkdownView and the streaming
/// AssistantBubble/Thinking rows so the plain→Markdown swap can't shift the layout.
enum ProseLayout {
    #if os(iOS)
    static let lineSpacing: CGFloat = 4.5
    static let bilingualLineSpacing: CGFloat = 4
    static let recapLineSpacing: CGFloat = 4.5
    /// A wrapped table cell's 15pt lines, about Android's 23sp.
    static let tableLineSpacing: CGFloat = 3
    #else
    static let lineSpacing: CGFloat = 6
    /// Additive leading for 12.5pt bilingual originals toward web's `line-height: 1.55`.
    static let bilingualLineSpacing: CGFloat = 5
    /// Additive leading for 13pt recap lines toward web's `line-height: 1.55`.
    static let recapLineSpacing: CGFloat = 4
    /// Additive leading for 13pt table cells toward web's `line-height: 1.5`.
    static let tableLineSpacing: CGFloat = 3.5
    #endif
}

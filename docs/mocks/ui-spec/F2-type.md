# F2 · Type scale

Eight named steps, each with a desktop size and a touch size. Clients draw them in the system font (SF Pro, Roboto, the web's system stack); Inter stands in here. Touch sizes follow Dynamic Type / font scale. Desktop sizes are base sizes: the web follows browser zoom, and the Mac scales them with View ▸ Bigger / Smaller (`OrbitTextScale`).

Group: Foundations. Mockup: `F2-type.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Steps

| Step | Use | Desktop (size/line · weight) | Touch | Apple · Android name |
|---|---|---|---|---|
| Page title | page header, nav bar | 20/28 · 600 | 22/28 · 700 | Mac `orbitPageTitle` (Mac only) · iOS `.title2` bold · Android `headlineMedium` 22/28 600 → 700 |
| Section title | card and dialog titles | 16/24 · 600 | 17/22 · 600 | iOS `.headline` · Android `titleMedium` 17/24 → 17/22 |
| Body | text, list titles, controls | 14/22 · 400 | 17/22 · 400 | `orbitProse` (iOS `.body`) · Android `bodyLarge` 17/24 → 17/22 |
| Subtext | row second lines, descriptions | 13/20 · 400 | 15/20 · 400 | `orbitSubtext` (iOS `.subheadline`) · Android `bodyMedium` 15/21 → 15/20 |
| Label | small buttons, badges, field help | 12/20 · 500 | 13/18 · 500 | `orbitLabel` (iOS `.footnote`) · Android `labelMedium` 13/18, unchanged |
| Meta | times, counts, captions | 12/18 · 400 | 12/16 · 400 | `orbitMeta` is iOS `.caption2` (11) today → `.caption` (12) · Android `bodySmall` 13/18 → 12/16 |
| Overline | group headers | 11/16 · 500 | 13/18 · 400 | `orbitSectionLabel` (iOS `.caption2`) → grouped-list header (`.footnote`) · Android `labelSmall` 11/16 → 13/18 |
| Mono | paths, branches, commands | 12/18 · 400 | 13/18 · 400 | `orbitMono` (iOS `.footnote` mono) · Android `Mono` |

## Notes

Rules

**Name the step, never a size.** The `font-tokens` check already bans `system(size:)` on Apple; the same check comes to Android's 121 `fontSize =` literals and to web CSS.

**Two weights in body copy**: 400 and 600. Use 500 only for labels and buttons; 700 only for touch page titles.

**Numbers that change in place** (counts, timers) use tabular figures.

What changes per client

**Web**: new `--type-*` variables. Existing CSS moves to them as each page migrates.

**Apple**: `Typography.swift` has most steps already; on iOS each maps to a text style (right-hand column), on the Mac to a size scaled by `OrbitTextScale`. Changes: iOS `orbitMeta` moves from `.caption2` to `.caption`; iOS gets a page-title step (today `orbitPageTitle` exists on the Mac only).

**Android**: the `Typography` in `OrbitTheme.kt` is close to the iOS ramp. Changes: line heights 24 → 22 for body and section title, 21 → 20 for subtext, `bodySmall` 13 → 12, `labelSmall` 11 → 13, page title weight 600 → 700. Literal sizes go through the check.

Question for you

Touch body is 17 (iOS default); the web on a phone today draws 14–15. Should mobile web move to the touch column?

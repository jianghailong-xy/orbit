# 17 · Empty state

What a list or page shows when it has nothing in it: what would be here, and the one thing to do about it.

Group: Wave 3 · containers and feedback. Mockup: `17-empty-state.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Art | 64 tile, radius 18, icon 28 | same |
| Title | 16 · 600 | 17 · 600 |
| Line | 13 · text-3, max 300 wide | 15 |
| Action | one Button, 16 below | same |
| Small (inline) | 32 tile + one line | same |

## Rules

- **Say what would be here**, then the one way to fill it. No jokes, no "Oops".
- **Three kinds**: nothing yet (primary action), nothing found (widen the search), couldn't load (Retry, error icon).
- **Glyphs, not illustrations.** The web's antd illustrations go.
- Inside a section, use the small form.

## One implementation per client

|  |  |
|---|---|
| Web | `Empty` + `Result` merge into `EmptyState` |
| macOS + iOS | `OrbitEmptyState` (drawn the same on Mac and iOS) |
| Android | `OrbitEmptyState` |
| Replaces | Apple `ContentUnavailableView` (82) · Android ad hoc · web antd illustrations |
| Stays native | — |

# 14 · Card

A raised surface that groups one object or one decision. The card frame is shared; what goes inside belongs to each feature.

Group: Wave 3 · containers and feedback. Mockup: `14-card.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Radius | 10 | 14 |
| Border | border-subtle 1 px | none on grouped bg; subtle on plain |
| Shadow | level 1 (light only) | none |
| Header | 14 × 16 padding, title 16 · 600 | 17 · 600 |
| Body padding | 16 | 16 |
| Gap between cards | 12 | 12 |

## Rules

- **A card is one thing.** Never nest a card in a card; use a divider or a quiet panel.
- **A whole-card click** has a hover state and opens the object; buttons inside it keep their own action.
- **Status cards** get a quiet tint and an icon, only for states that need action.
- **Don't** use a card just to add a border around a page section.

## One implementation per client

|  |  |
|---|---|
| Web | `Card` (exists; radius 8 → 10) |
| macOS + iOS | `OrbitCard { header: footer: }` |
| Android | `OrbitCard` over `Surface` |
| Replaces | Apple 46 private `*Card` frames (content stays) · Android `Card`, ad hoc `Surface` frames · web per-feature card CSS |
| Stays native | — |

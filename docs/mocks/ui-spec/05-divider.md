# 05 · Divider

A 1-px line that separates groups. It has a colour and an inset, and nothing else. Use a divider only when spacing alone can't separate the groups.

Group: Wave 1 · actions and status. Mockup: `05-divider.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Weight | 1 px | 1 px (hairline allowed) |
| Colour | border-subtle; strong = border | same |
| Inset in lists | none (rows are rounded) | to the text start |
| Label | 12 · 500 · text-3 | 13 |

## Rules

- **Prefer space over lines.** A divider between items that are already 16 px apart is noise.
- **Inset dividers** on touch lists start where the text starts.
- **Don't** stack a divider against a card edge or a section header.

## One implementation per client

|  |  |
|---|---|
| Web | CSS `.orbit-divider` |
| macOS + iOS | `OrbitDivider(inset:)` |
| Android | `OrbitDivider(inset)` |
| Replaces | tokens only; no check (270 Apple and 234 Android calls keep working) |
| Stays native | List separators on iOS/Android |

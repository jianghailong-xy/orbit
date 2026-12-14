# 25 · Menu

A list of actions on one object, opened from ⋯, a button, or right-click / long-press. The order of items is shared; the menu itself is drawn natively.

Group: Wave 4 · overlays. Mockup: `25-menu.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Surface | elevated, radius 18, padding 8, level 2 | system |
| Item | 38 high, 15, radius 10 | 44 pt / 48 dp high, 17 |
| Icon | 16, text-3, leading | platform side |
| Shortcut | 12 · text-3, trailing | — |
| Destructive | last, after a divider, with its icon | system destructive role |

## Rules

- **Same items, same order, same words** on every client, from one shared list per object (a test compares them).
- **Disabled items stay and say why**, unless they never apply to this person.
- **Seven items or fewer** at the top level; group the rest in a submenu.
- **Right-click and long-press open the same menu** as ⋯.

## One implementation per client

|  |  |
|---|---|
| Web | `Menu` (exists) |
| macOS + iOS | `Menu` built from a shared `OrbitMenuSpec` |
| Android | `OrbitDropdownMenu` (exists) from the same spec |
| Replaces | hand-built item lists in Apple `Menu` (205) and Android `DropdownMenu` (70) |
| Stays native | menu chrome, context menus, keyboard navigation |

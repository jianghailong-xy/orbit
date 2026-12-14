# 26 · Popover

A small anchored panel with a little content and maybe an action, for a detail that belongs to one control. Desktop only; on touch it becomes a sheet.

Group: Wave 4 · overlays. Mockup: `26-popover.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Width | 280–360 | sheet, medium detent |
| Radius / padding | 12 / 12 (the web today) | system |
| Arrow | 11, toward the anchor | — |
| Opens | on click (not hover) | on tap |

## Rules

- **Opens on click**, closes on outside click or Esc.
- **A few lines and at most one action.** Anything longer is a Drawer.
- **Not a tooltip**: it can hold controls.

## One implementation per client

|  |  |
|---|---|
| Web | `Popover` (exists) |
| macOS + iOS | Mac `.popover`; iOS `.sheet(.medium)` via `.orbitPopover` |
| Android | `OrbitSheet` |
| Replaces | Apple direct `.popover` (15) |
| Stays native | Mac popover chrome |

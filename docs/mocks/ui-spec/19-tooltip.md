# 19 · Tooltip

Names an icon button, shows its shortcut, or shows the full text of something cut off. Desktop only.

Group: Wave 3 · containers and feedback. Mockup: `19-tooltip.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Surface | tooltip bg (85% black; #46464A dark) | — |
| Text | 12.5 · white, max 250 wide | — |
| Radius / padding | 10 / 6 × 10 | — |
| Delay | 500 ms in, 0 out; 0 when moving between | — |
| Shortcut | key chip after the name | — |

## Rules

- **Never the only place** for information a person needs to act.
- **Nothing clickable inside**; that is a Popover.
- **Mac uses the same words** as the web (from `.help()`); the Mac draws it natively.

## One implementation per client

|  |  |
|---|---|
| Web | `Tooltip` (exists) |
| macOS + iOS | `.help()` on Mac (native drawing; wording spec only) |
| Android | — |
| Replaces | — |
| Stays native | Mac tooltip drawing |

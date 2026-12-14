# 02 · Icon button

A button with only an icon. It always has an accessible name, which also shows as the tooltip on desktop. It comes in Button's kinds plus a circle shape for floating and header actions.

Group: Wave 1 · actions and status. Mockup: `02-icon-button.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Size s / m / l | 24 / 32 / 40 square | 30 / 36 / 50 square |
| Glyph | 14 / 16 / 18 | 15 / 17 / 20 |
| Shape | Button radius; circle for floating | circle in headers and composer |
| Hit target | the button | ≥ 44 pt / 48 dp |
| Badge dot | 8, 2-px ring in bg | 8, 2-px ring |

## Rules

- **Every icon button has a name**: it is the desktop tooltip and the screen-reader label. The build fails without it (a lint on each client).
- **Only for well-known actions** (more, close, search, send, copy). If a person would have to guess, use a Button with a label.
- **Toolbars use text kind**; framed icon buttons only beside framed buttons.
- **"More" is ⋯ everywhere.** Android's ⋮ moves to ⋯.

## One implementation per client

|  |  |
|---|---|
| Web | `Button` with `icon` and no children (exists); `shape="circle"` added |
| macOS + iOS | `OrbitIconButton(symbol, label:, kind:)` |
| Android | `OrbitIconButton(icon, label, kind)` |
| Replaces | Apple `.plain` + `Image` buttons, `CirclePress` · Android `IconButton`, `FilledIconButton`, `SessionHeaderCircleButton`, `SheetCircleIconButton` |
| Stays native | toolbar placement (macOS toolbar, iOS nav bar) |

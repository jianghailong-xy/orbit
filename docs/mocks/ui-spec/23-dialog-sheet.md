# 23 · Dialog and sheet

A short task done on top of the page (a form, a picker) that ends in Done or Cancel. Desktop: a centred dialog. Touch: a sheet from the bottom.

Group: Wave 4 · overlays. Mockup: `23-dialog-sheet.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Width | 440 / 520 / 720 | full width; medium or large detent |
| Radius | 18 | 16 top corners (system) |
| Header | title 16 · 600 + ✕ | Cancel · title · Done in the bar |
| Footer | right-aligned: Cancel, primary | none; actions in the header |
| Scrim | scrim, click outside = Cancel (unless edited) | system |

## Rules

- **One nested level at most**: a confirm on top of a dialog ("Discard changes?"). A dialog never opens a second dialog; push inside it instead.
- **Unsaved changes**: closing asks "Discard changes?"
- **Keyboard**: focus moves to the first field when it opens, Tab stays inside, Esc is Cancel, and focus returns to the control that opened it.
- **Primary action on the right** on desktop; top right on touch (iOS), with the same words on Android.
- A long or multi-step task is a page or a Drawer, not a dialog.

## One implementation per client

|  |  |
|---|---|
| Web | `Dialog` (exists) |
| macOS + iOS | `.orbitSheet`: Mac sheet with `OrbitDialogChrome`; iOS sheet with nav-bar actions |
| Android | `OrbitSheet` over `ModalBottomSheet` with the same header |
| Replaces | Apple direct `.sheet` chrome (153) · Android `ModalBottomSheet` (29) and custom `Dialog`s |
| Stays native | presentation, detents, swipe to dismiss |

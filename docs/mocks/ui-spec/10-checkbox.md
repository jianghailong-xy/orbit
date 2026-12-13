# 10 · Checkbox

Choose any number of independent items, or agree to one thing, applied when a form is submitted. On touch, row selection uses a check in a circle instead (see List row, sheet 15).

Group: Wave 2 · inputs. Mockup: `10-checkbox.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Box | 16, radius 4 | 22, radius 5 |
| Hit target | box + label | whole row, ≥ 44 |
| Label gap | 8 | 8 |
| Check | page colour on ink fill | same |
| Description | 12 · text-3 | 13 |

## Rules

- **The label is clickable.** Clicking anywhere on the row toggles it.
- **Mixed** only for a parent that controls children.
- **Use a Switch** when the change applies immediately.
- **A required agreement** shows its error under the label when submitting.

## One implementation per client

|  |  |
|---|---|
| Web | `Checkbox` (exists) |
| macOS + iOS | `OrbitCheckbox` (Mac: native checkbox look via tokens; iOS: drawn) |
| Android | `OrbitCheckbox` |
| Replaces | Apple `.toggleStyle(.checkbox)` (6) and drawn checkmarks · Android `Checkbox` (9) |
| Stays native | Mac keyboard focus ring |

# 22 · Confirm dialog

Asks before doing something that can't be undone. Each platform draws it with its own system alert; the words, order and destructive role are shared.

Group: Wave 4 · overlays. Mockup: `22-confirm-dialog.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Width | 440 (wide 520) | system |
| Radius / padding | 18 / 20 × 24 | system |
| Title | question, 16 · 600 | system title |
| Body | consequence, 14 · text-2 | system |
| Buttons | right; Cancel then confirm | system order; confirm marked destructive |

## Rules

- **Title is the question** with the object's name. Body says what happens and whether it can be undone.
- **The confirm button repeats the verb** ("Delete project"), never "OK".
- **Reversible? Don't ask.** Do it and offer Undo in a Toast.
- **Escape / Cancel / tapping outside** never confirms.
- Popconfirm (small anchored confirm) on web becomes this dialog, so every client asks the same way.

## One implementation per client

|  |  |
|---|---|
| Web | `ConfirmDialog` (exists); `Popconfirm` retires |
| macOS + iOS | `.orbitConfirm(_:)` over `.alert`/`.confirmationDialog` |
| Android | `OrbitConfirmDialog` over `AlertDialog` |
| Replaces | web `Popconfirm` (18) · Apple direct `.alert` (56) · Android direct `AlertDialog` (91) |
| Stays native | alert chrome, button order, keyboard (Esc/Return) |
